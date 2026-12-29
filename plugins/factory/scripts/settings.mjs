// Joins the settings from every place they can be written, and refuses mistakes.
// Problems name the setting and never repeat its value, which could hold personal information.

// Later ones win.
const PLACES = ["home", "project", "run"];

const rule = (test, wants) => value => test(value) ? null : `must be ${wants}`;
const whole = (min, max) => rule(v => Number.isInteger(v) && v >= min && v <= max, `a whole number from ${min} to ${max}`);
const oneOf = names => rule(v => names.includes(v), `one of: ${names.join(", ")}`);
const yesOrNo = rule(v => typeof v === "boolean", "true or false");
const listOf = (test, wants) => rule(v => Array.isArray(v) && v.every(test), `a list of ${wants}`);

const isTrimmed = v => typeof v === "string" && v !== "" && v.trim() === v;

// Commands never run in a shell, so anything only a shell understands is refused here instead of going wrong later:
// "a && b", "a | b", "$HOME", "*.js", "~/x" and "NAME=1 a". Inside quotes most of it is ordinary text.
const WORD = /(?:'[^'\n]*'|"[^"$`\\\n]*"|[^\s'"$`\\|&;<>()*?[\]{}~#]|(?<=[^\s])[~#])+/y;

// The program and its arguments, or null when the command needs a shell.
export function commandWords(command) {
  const words = [];
  for (let at = 0; at < command.length;) {
    WORD.lastIndex = at;
    const [word] = WORD.exec(command) ?? [];
    if (!word) return null;
    words.push(word.replace(/'([^']*)'|"([^"]*)"/g, (_, single, double) => single ?? double));
    at = WORD.lastIndex;
    const [spaces] = command.slice(at).match(/^[ \t]*/);
    if (!spaces && at < command.length) return null;
    at += spaces.length;
  }
  return !words.length || !words[0] || /^\w+=/.test(command) ? null : words;
}
const command = rule(v => v === "" || (isTrimmed(v) && commandWords(v) !== null),
  "one command without spaces around it, or empty. It does not run in a shell, so put anything with &&, |, $ or * in a script and name that");
const email = rule(v => v === "" || (typeof v === "string" && /^[^\s@<>]+@[^\s@<>]+$/.test(v)), "one email address, or empty");
const words = listOf(isTrimmed, "texts that are not empty and have no spaces around them");

// The matcher reads any other special character as itself, and paths start at the top of the repo.
// These would match nothing without a warning: "*.{ts,tsx}", "[ab].js", "@(a|b)", "!a", "a\b", "/src", "./src" and "src/".
const OTHER_PATTERNS = /[{}[\]\\]|[@+!?*]\(|^!/;
const EMPTY_OR_DOTS = /(^|\/)\.{0,2}(\/|$)/;
const patterns = listOf(v => isTrimmed(v) && !OTHER_PATTERNS.test(v) && !EMPTY_OR_DOTS.test(v),
  'paths from the top of the repo, such as "src/auth/**", with only **, * and ? as wildcards');

const model = oneOf(["haiku", "sonnet", "opus"]);
const run = oneOf(["auto", "always", "never"]);
const rounds = whole(1, 10);

// Every setting: its default and its check. The upper limits keep the circuit breaker from being switched off with a huge number.
const SETTINGS = {
  "schema": [1, oneOf([1])],
  "identity.email": ["", email],
  "commands.install": ["", command],
  "commands.test": ["", command],
  "commands.lint": ["", command],
  "commands.build": ["", command],
  "agents.critic.model": ["opus", model],
  "agents.builder.model": ["sonnet", model],
  "agents.builder.smallTaskModel": ["haiku", model],
  "agents.builder.lastTryModel": ["opus", model],
  "agents.code.model": ["sonnet", model],
  "agents.code.run": ["auto", run],
  "agents.code.maxRounds": [undefined, rounds],
  "agents.security.model": ["opus", model],
  "agents.security.run": ["auto", run],
  "agents.security.quickModel": ["haiku", model],
  "agents.ui.model": ["sonnet", model],
  "agents.ui.run": ["auto", run],
  "agents.ui.maxRounds": [1, rounds],
  "agents.qa.model": ["sonnet", model],
  "agents.qa.run": ["auto", run],
  "agents.qa.maxRounds": [undefined, rounds],
  "agents.gatekeeper.model": ["opus", model],
  "review.maxRounds": [2, rounds],
  "review.maxCheckFixes": [3, whole(1, 10)],
  "review.lastTry": [true, yesOrNo],
  "review.alwaysReview.security": [[], patterns],
  "review.alwaysReview.ui": [[], patterns],
  "limits.parallel": [1, whole(1, 3)],
  "limits.tasksPerRun": [0, whole(0, 1000)],
  "limits.agentMinutes": [30, whole(1, 240)],
  "limits.agentRuns": [20, whole(1, 100)],
  "limits.stuckInARow": [2, whole(1, 10)],
  "limits.pauseAtUsage": [80, whole(1, 100)],
  "limits.pauseAtNeedsYou": [3, whole(1, 20)],
  "taskSize.maxFiles": [5, whole(1, 50)],
  "taskSize.maxChangedLines": [300, whole(1, 5000)],
  "taskSize.maxAcceptance": [5, whole(1, 20)],
  "merge.auto": [true, yesOrNo],
  "merge.method": ["squash", oneOf(["squash", "merge", "rebase"])],
  "personalInfo.extraTerms": [[], words],
  "personalInfo.allowed": [[], words],
  "needsYou.extraReasons": [[], rule(v => Array.isArray(v) && !v.length, "an empty list, because extra reasons are not supported yet")],
  "notify.needsYou": [true, yesOrNo],
  "notify.runEnded": [true, yesOrNo],
  "dashboard.port": [4750, whole(1024, 65535)]
};
// A project could otherwise weaken a check that protects the owner.
const HOME_ONLY = ["identity", "personalInfo.allowed"];
// A project could otherwise drop the owner's own words.
const ADDS_UP = "personalInfo.extraTerms";
// Without their own value, these follow another setting.
const FOLLOWS = { "agents.code.maxRounds": "review.maxRounds", "agents.qa.maxRounds": "review.maxRounds" };

const GROUPS = new Set(Object.keys(SETTINGS).flatMap(name =>
  name.split(".").slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join("."))));
const HOLDS_PERSONAL = ["identity", "personalInfo"];

// A mistyped name is repeated so it can be found, unless it could be personal information or a key.
const unknown = (group, key) => {
  const isPlain = /^[a-z]{1,30}$/i.test(key) && !HOLDS_PERSONAL.includes(group);
  const place = group ? ` in "${group}"` : "";
  return isPlain ? `"${key}"${place} is not a setting` : `there is an unknown setting${place}`;
};

// Gives `{ found, problems }`, with `found` as a list of [name, value].
function readGroup(value, group, place) {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return { found: [], problems: [`${group || "the settings"} must be an object`] };
  const parts = Object.entries(value).map(([key, inner]) => {
    const name = group ? `${group}.${key}` : key;
    const refuse = problem => ({ found: [], problems: [problem] });
    // A key with a dot, such as "limits.parallel", would look like a real name here.
    if (key.includes(".") || !(GROUPS.has(name) || Object.hasOwn(SETTINGS, name))) return refuse(unknown(group, key));
    if (place !== "home" && HOME_ONLY.includes(name)) return refuse(`${name} is accepted only from ~/.ronkit/config.json`);
    if (GROUPS.has(name)) return readGroup(inner, name, place);
    const problem = SETTINGS[name][1](inner);
    return problem ? refuse(`${name} ${problem}`) : { found: [[name, inner]], problems: [] };
  });
  return { found: parts.flatMap(p => p.found), problems: parts.flatMap(p => p.problems) };
}

const nest = flat => {
  const all = {};
  for (const [name, value] of flat) {
    const path = name.split("."), last = path.pop();
    path.reduce((at, key) => at[key] ??= {}, all)[last] = structuredClone(value);
  }
  return all;
};

// `home`, `project` and `run`: what was written in each place, already parsed. Leave out a place that has nothing.
// Gives `{ settings, sources }`, or `{ problems }` when anything is wrong.
// `sources` has every setting by its full name, with the places its value came from: "default", or one or more of PLACES.
export function joinSettings(written = {}) {
  const read = PLACES.filter(place => written[place] !== undefined)
    .map(place => ({ place, ...readGroup(written[place], "", place) }));
  const problems = read.flatMap(({ place, problems }) => problems.map(p => `${place}: ${p}`));
  if (problems.length) return { problems };

  const joined = new Map(Object.entries(SETTINGS).map(([name, [value]]) => [name, { value, from: ["default"] }]));
  for (const { place, found } of read) for (const [name, value] of found) {
    if (name !== ADDS_UP) joined.set(name, { value, from: [place] });
    else if (value.length) {
      const before = joined.get(name);
      joined.set(name, { value: [...new Set([...before.value, ...value])], from: [...before.from.filter(f => f !== "default"), place] });
    }
  }
  for (const [name, followed] of Object.entries(FOLLOWS))
    if (joined.get(name).value === undefined) joined.set(name, joined.get(followed));

  const all = [...joined];
  return {
    settings: nest(all.map(([name, { value }]) => [name, value])),
    sources: Object.fromEntries(all.map(([name, { from }]) => [name, [...from]]))
  };
}
