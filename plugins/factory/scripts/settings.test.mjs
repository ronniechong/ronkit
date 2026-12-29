import assert from "node:assert/strict";
import { test } from "node:test";
import { ranTooLong } from "./breaker.mjs";
import { advance, newState } from "./engine.mjs";
import { chooseReviewers } from "./reviewers.mjs";
import { commandWords, joinSettings } from "./settings.mjs";
import { recover } from "./recover.mjs";
import { simulate } from "./simulate/milestone.mjs";

const DEFAULTS = {
  schema: 1, identity: { email: "" }, commands: { install: "", test: "", lint: "", build: "" },
  agents: {
    critic: { model: "opus" }, builder: { model: "sonnet", smallTaskModel: "haiku", lastTryModel: "opus" },
    code: { model: "sonnet", run: "auto", maxRounds: 2 }, security: { model: "opus", run: "auto", quickModel: "haiku" },
    ui: { model: "sonnet", run: "auto", maxRounds: 1 }, qa: { model: "sonnet", run: "auto", maxRounds: 2 }, gatekeeper: { model: "opus" }
  },
  review: { maxRounds: 2, maxCheckFixes: 3, lastTry: true, alwaysReview: { security: [], ui: [] } },
  limits: { parallel: 1, tasksPerRun: 0, agentMinutes: 30, agentRuns: 20, stuckInARow: 2, pauseAtUsage: 80, pauseAtNeedsYou: 3 },
  taskSize: { maxFiles: 5, maxChangedLines: 300, maxAcceptance: 5 }, merge: { auto: true, method: "squash" },
  personalInfo: { extraTerms: [], allowed: [] }, needsYou: { extraReasons: [] }, notify: { needsYou: true, runEnded: true },
  dashboard: { port: 4750 }
};
const PLACES = ["home", "project", "run"];
const SECRETS = ["jo@example.com", "SecretWord"];

const at = (name, value) => name.split(".").reduceRight((inner, key) => ({ [key]: inner }), value);
const get = (object, name) => name.split(".").reduce((o, key) => o[key], object);
const join = (place, value) => joinSettings({ [place]: value });
const freeze = value => {
  if (value && typeof value === "object") Object.values(value).forEach(freeze);
  return Object.freeze(value);
};

const whole = (min, max) => [[min, min + 1, max - 1, max], [min - 1, max + 1, 1.5, "2", null]];
const names = (good, wrong, wrongCase) => [good, [wrong, wrongCase, "", null, 5]];
const model = names(["haiku", "sonnet", "opus"], "gpt", "Opus");
const run = names(["auto", "always", "never"], "sometimes", "Auto");
const yesNo = [[true, false], ["true", "yes", 1, 0, null]];
const command = [["", "npm test", "make -j 4"], [" npm test", "npm test ", " SecretWord", "SecretWord ", 5, null, []]];
const patterns = [
  [[], ["src/auth/**"], ["**/*.css", "a?c.js"], [".env", "src/.env", "app/(auth)/**", "+page.js"]],
  [["*.{ts,tsx}"], ["[ab].js"], ["@(a|b).js"], ["+(a).js"], ["!a.js"], ["a\\b.js"], ["/src/a.js"], ["./src/a.js"], ["../a.js"],
    ["src/../a.js"], ["src//a.js"], ["src/"], [""], [" a.js"], ["SecretWord "], ["ok.js", "src/"], "src/a.js", [5], null]
];
const words = [[["a"], ["a b", "c"]], [[""], [" a"], ["a "], ["SecretWord "], "a", [1], null]];

const TABLE = {
  "schema": [[1], [0, 2, "1", 1.5, null]],
  "identity.email": [["", "jo@example.com"], ["jo@example.com ", "jo@", "@example.com", "a b@example.com", "<jo@example.com>", "SecretWord", 5, null]],
  "commands.install": command, "commands.test": command, "commands.lint": command, "commands.build": command,
  "agents.critic.model": model, "agents.builder.model": model, "agents.builder.smallTaskModel": model, "agents.builder.lastTryModel": model,
  "agents.code.model": model, "agents.code.run": run, "agents.code.maxRounds": whole(1, 10),
  "agents.security.model": model, "agents.security.run": run, "agents.security.quickModel": model,
  "agents.ui.model": model, "agents.ui.run": run, "agents.ui.maxRounds": whole(1, 10),
  "agents.qa.model": model, "agents.qa.run": run, "agents.qa.maxRounds": whole(1, 10), "agents.gatekeeper.model": model,
  "review.maxRounds": whole(1, 10), "review.maxCheckFixes": whole(1, 10), "review.lastTry": yesNo,
  "review.alwaysReview.security": patterns, "review.alwaysReview.ui": patterns,
  "limits.parallel": whole(1, 3), "limits.tasksPerRun": whole(0, 1000), "limits.agentMinutes": whole(1, 240),
  "limits.agentRuns": whole(1, 100), "limits.stuckInARow": whole(1, 10), "limits.pauseAtUsage": whole(1, 100),
  "limits.pauseAtNeedsYou": whole(1, 20), "taskSize.maxFiles": whole(1, 50), "taskSize.maxChangedLines": whole(1, 5000),
  "taskSize.maxAcceptance": whole(1, 20), "merge.auto": yesNo, "merge.method": names(["squash", "merge", "rebase"], "octopus", "Squash"),
  "personalInfo.extraTerms": words, "personalInfo.allowed": words,
  "needsYou.extraReasons": [[[]], [["SecretWord"], [""], "x", {}, null]], "notify.needsYou": yesNo, "notify.runEnded": yesNo,
  "dashboard.port": whole(1024, 65535)
};
const { sources: ALL } = joinSettings();
const GROUPS = [...new Set(Object.keys(ALL).flatMap(n => n.split(".").slice(0, -1).map((_, i, p) => p.slice(0, i + 1).join("."))))];

test("nothing written gives the defaults", () => {
  for (const written of [undefined, {}, { home: {} }, { home: {}, project: {}, run: {} }]) {
    const { settings, sources } = joinSettings(written);
    assert.deepEqual(settings, DEFAULTS);
    assert.deepEqual(Object.values(sources).filter(s => s.length !== 1 || s[0] !== "default"), []);
  }
});

test("the later place wins, for all eight ways of writing a setting", () => {
  const written = { home: 11, project: 22, run: 33 };
  const cases = [
    [[], 30, ["default"]], [["home"], 11, ["home"]], [["project"], 22, ["project"]], [["run"], 33, ["run"]],
    [["home", "project"], 22, ["project"]], [["home", "run"], 33, ["run"]], [["project", "run"], 33, ["run"]],
    [["home", "project", "run"], 33, ["run"]]
  ];
  for (const [who, value, from] of cases) {
    const { settings, sources } = joinSettings(Object.fromEntries(who.map(p => [p, at("limits.agentMinutes", written[p])])));
    assert.equal(settings.limits.agentMinutes, value, who.join());
    assert.deepEqual(sources["limits.agentMinutes"], from, who.join());
  }
});

test("objects are joined and lists are replaced", () => {
  const r = joinSettings({
    home: { limits: { parallel: 2 }, review: { alwaysReview: { security: ["a/**"], ui: ["b/**"] } } },
    project: { limits: { agentRuns: 7 }, review: { alwaysReview: { security: ["c/**"] } } }
  });
  assert.deepEqual([r.settings.limits.parallel, r.settings.limits.agentRuns, r.settings.limits.stuckInARow], [2, 7, 2]);
  assert.deepEqual(r.settings.review.alwaysReview, { security: ["c/**"], ui: ["b/**"] });
  assert.deepEqual(r.sources["limits.parallel"], ["home"]);
  const emptied = joinSettings({ home: at("review.alwaysReview.ui", ["b/**"]), run: at("review.alwaysReview.ui", []) });
  assert.deepEqual(emptied.settings.review.alwaysReview.ui, []);
  assert.deepEqual(emptied.sources["review.alwaysReview.ui"], ["run"]);
});

test("extra terms add up over all places without repeats", () => {
  const terms = (...lists) => joinSettings(Object.fromEntries(lists.map((l, i) => [PLACES[i], at("personalInfo.extraTerms", l)])));
  const all = terms(["a", "b"], ["b", "c"], ["d"]);
  assert.deepEqual(all.settings.personalInfo.extraTerms, ["a", "b", "c", "d"]);
  assert.deepEqual(all.sources["personalInfo.extraTerms"], ["home", "project", "run"]);
  const kept = terms(["a"], [], ["e"]);
  assert.deepEqual(kept.settings.personalInfo.extraTerms, ["a", "e"]);
  assert.deepEqual(kept.sources["personalInfo.extraTerms"], ["home", "run"]);
  assert.deepEqual(terms(["a"], []).settings.personalInfo.extraTerms, ["a"]);
  assert.deepEqual(terms([], []).sources["personalInfo.extraTerms"], ["default"]);
  assert.deepEqual(terms([], ["x"]).sources["personalInfo.extraTerms"], ["project"]);
});

test("code and qa follow the review rounds unless they have their own", () => {
  const { settings, sources } = join("home", { review: { maxRounds: 4 }, agents: { qa: { maxRounds: 1 } } });
  assert.deepEqual([settings.agents.code.maxRounds, settings.agents.qa.maxRounds, settings.agents.ui.maxRounds], [4, 1, 1]);
  assert.deepEqual([sources["agents.code.maxRounds"], sources["agents.ui.maxRounds"]], [["home"], ["default"]]);
});

test("the table covers every setting", () => {
  assert.deepEqual(Object.keys(TABLE).sort(), Object.keys(ALL).sort());
});

test("every good value is accepted and every bad one is refused", () => {
  for (const [name, [good, bad]] of Object.entries(TABLE)) {
    for (const value of good) {
      const r = join("home", at(name, value));
      assert.equal(r.problems, undefined, `${name} ${JSON.stringify(value)}`);
      assert.deepEqual(get(r.settings, name), value, name);
      assert.deepEqual(r.sources[name], ["home"], name);
    }
    for (const value of bad) {
      const { problems, settings } = join("home", at(name, value));
      assert.equal(problems?.length, 1, `${name} ${JSON.stringify(value)}`);
      assert.ok(problems[0].startsWith("home: ") && problems[0].includes(name), problems[0]);
      assert.equal(settings, undefined);
    }
  }
});

test("good patterns bring in full security for a path they match", () => {
  const paths = {
    "src/auth/**": "src/auth/login.js", "**/*.css": "a/b/site.css", "a?c.js": "abc.js", ".env": ".env",
    "src/.env": "src/.env", "app/(auth)/**": "app/(auth)/page.js", "+page.js": "+page.js"
  };
  for (const [pattern, file] of Object.entries(paths)) {
    const { settings } = join("home", at("review.alwaysReview.security", [pattern]));
    const task = { type: "docs", areas: [], risk: "low", round: 1, lastTry: false, files: [file], findings: [] };
    assert.ok(chooseReviewers(task, settings).includes("security"), pattern);
    assert.ok(!chooseReviewers({ ...task, files: ["other.txt"] }, settings).includes("security"), pattern);
  }
});

test("identity and allowed personal info are accepted only from home", () => {
  const home = [{ identity: {} }, { identity: { email: "jo@example.com" } }, { personalInfo: { allowed: [] } }, { personalInfo: { allowed: ["a"] } }];
  for (const value of home) {
    assert.equal(join("home", value).problems, undefined);
    for (const place of ["project", "run"]) {
      const { problems, settings } = join(place, value);
      assert.equal(problems.length, 1);
      assert.ok(problems[0].startsWith(`${place}: `));
      assert.equal(settings, undefined);
    }
  }
});

test("unknown settings are refused everywhere, and odd names are not repeated", () => {
  for (const place of PLACES) for (const group of ["", ...GROUPS]) {
    const hidden = ["identity", "personalInfo"].includes(group);
    const add = (key, value = 1) => join(place, group ? at(group, { [key]: value }) : { [key]: value });
    const plain = add("bogus").problems;
    assert.ok(plain.length >= 1 && plain.every(p => p.startsWith(`${place}: `)), `${place} ${group}`);
    assert.equal(plain.some(p => p.includes("bogus")), !hidden, `${place} ${group}`);
    for (const key of ["bad-name1", "jo@example.com", "x".repeat(31)]) {
      const { problems } = add(key, "SecretWord");
      assert.ok(problems.length >= 1);
      assert.ok(!JSON.stringify(problems).includes(key) && !JSON.stringify(problems).includes("SecretWord"), key);
    }
  }
});

test("keys that would look like real names or reach into objects are refused", () => {
  const polluted = JSON.parse('{"__proto__": {"x": 1}}');
  const cases = [
    { limits: { "limits.parallel": 2 } }, { "limits.parallel": 2 }, { agents: { security: { maxRounds: 2 } } },
    polluted, { limits: JSON.parse('{"__proto__": 1}') }, { constructor: 1 }, { toString: 1 }, { limits: { constructor: 1, toString: 1 } }
  ];
  for (const written of cases) for (const place of PLACES) {
    const { problems, settings } = join(place, written);
    assert.ok(problems.length >= 1, JSON.stringify(written));
    assert.equal(settings, undefined);
  }
  assert.equal(Object.prototype.x, undefined);
});

test("groups and places of the wrong kind are refused, and undefined means nothing written", () => {
  for (const wrong of [null, [], "text", 5]) for (const place of PLACES) {
    for (const written of [wrong, { limits: wrong }, { agents: { code: wrong } }, { review: { alwaysReview: wrong } }]) {
      const { problems } = join(place, written);
      assert.equal(problems.length, 1, JSON.stringify(written));
      assert.ok(problems[0].startsWith(`${place}: `));
    }
  }
  assert.deepEqual(joinSettings({ home: undefined, project: undefined, run: undefined }).settings, DEFAULTS);
});

test("all mistakes from all places are reported together", () => {
  const r = joinSettings({
    home: { limits: { parallel: 9, agentRuns: 0 } }, project: { merge: { method: "x" } }, run: { notify: { runEnded: "no" }, bogus: 1 }
  });
  assert.deepEqual(Object.keys(r), ["problems"]);
  assert.equal(r.problems.length, 5);
  for (const place of PLACES) assert.ok(r.problems.some(p => p.startsWith(`${place}: `)), place);
});

test("problems never contain a written value", () => {
  for (const [name, [, bad]] of Object.entries(TABLE)) for (const place of PLACES) for (const value of bad) {
    const text = JSON.stringify(join(place, at(name, value)).problems);
    for (const secret of SECRETS) assert.ok(!text.includes(secret), `${place} ${name} ${secret}`);
  }
});

test("the input is never changed and results are not shared", () => {
  const input = freeze({
    home: { personalInfo: { extraTerms: ["a"], allowed: ["b"] }, review: { alwaysReview: { security: ["x/**"] } } },
    project: { personalInfo: { extraTerms: ["c"] }, limits: { parallel: 2 } }
  });
  const copy = structuredClone(input);
  const first = joinSettings(input);
  first.settings.personalInfo.extraTerms.push("z");
  first.settings.review.alwaysReview.security.push("z");
  first.settings.personalInfo.allowed.push("z");
  first.settings.limits.parallel = 3;
  delete first.settings.merge;
  first.sources["limits.parallel"].push("run");
  first.sources["personalInfo.extraTerms"].length = 0;
  first.sources["agents.code.maxRounds"].push("run");
  assert.deepEqual(first.sources["review.maxRounds"], ["default"]);
  assert.deepEqual(input, copy);
  const second = joinSettings(input);
  assert.deepEqual(second.settings.personalInfo.extraTerms, ["a", "c"]);
  assert.deepEqual(second.settings.review.alwaysReview.security, ["x/**"]);
  assert.equal(second.settings.limits.parallel, 2);
  assert.deepEqual(second.sources["limits.parallel"], ["project"]);
  const defaults = joinSettings();
  defaults.settings.review.alwaysReview.ui.push("z");
  defaults.sources.schema.push("z");
  assert.deepEqual(joinSettings(), { settings: DEFAULTS, sources: ALL });
});

const strict = object => new Proxy(object, {
  get(target, key) {
    if (typeof key === "string" && !(key in target)) throw new Error(`there is no setting "${key}"`);
    const value = target[key];
    return value && typeof value === "object" && !Array.isArray(value) ? strict(value) : value;
  }
});

test("the rules work with joined settings, and read no setting that does not exist", () => {
  const joined = (state, event, context) => {
    const { settings, problems } = joinSettings({ project: context.settings });
    assert.equal(problems, undefined);
    return advance(state, event, { ...context, settings: strict(settings) });
  };
  for (let seed = 1; seed <= 200; seed++) {
    const wrapped = simulate(seed, { newState, advance: joined, recover });
    assert.deepEqual(wrapped.faults, [], `seed ${seed}`);
    assert.deepEqual(wrapped, simulate(seed, { newState, advance, recover }), `seed ${seed}`);
  }
});

test("an agent that ran 30 minutes is not too long, 31 is", () => {
  const { settings } = joinSettings();
  assert.equal(ranTooLong({ ranMinutes: 30, waitedMinutes: 0 }, settings), false);
  assert.equal(ranTooLong({ ranMinutes: 31, waitedMinutes: 0 }, settings), true);
  assert.equal(ranTooLong({ ranMinutes: 40, waitedMinutes: 10 }, settings), false);
});

const COMMAND_NAMES = ["install", "test", "lint", "build"];
const GOOD_COMMANDS = [
  ["npm test", ["npm", "test"]], ["make -j 4", ["make", "-j", "4"]], ["npm 'a b' \"c d\"", ["npm", "a b", "c d"]],
  ["echo a\"b c\"d", ["echo", "ab cd"]], ["echo a'b c'd\"e f\"", ["echo", "ab cde f"]], ["npm test ''", ["npm", "test", ""]],
  ["npm test \"\"", ["npm", "test", ""]], ["node --test 'x/*.mjs'", ["node", "--test", "x/*.mjs"]], ["echo a#b a~b", ["echo", "a#b", "a~b"]],
  ["node --x=1", ["node", "--x=1"]], ["npm    run   test", ["npm", "run", "test"]], ["npm\ttest\t-q", ["npm", "test", "-q"]],
  ["echo '$X' 'a && b' \"a | b\"", ["echo", "$X", "a && b", "a | b"]], ["echo \"# x\"", ["echo", "# x"]], ["a", ["a"]]
];
const BAD_COMMANDS = [
  "&&", "||", ";", "|", "&", ">", "<", "$X", "$(x)", "`x`", "\"`x`\"", "\"$X\"", "\\", "a\\ b", "\"a\\b\"", "*", "?", "[a]", "{a,b}", "~/x", "# x", "(x)", "\"a\nb\"", "'a\nb'",
  "\"x", "'x", "\"x'", "''"
];

test("a command is split into words, without a shell", () => {
  for (const [text, expected] of GOOD_COMMANDS) {
    assert.deepEqual(commandWords(text), expected, text);
    for (const name of COMMAND_NAMES) {
      const { settings, problems } = join("project", at(`commands.${name}`, text));
      assert.deepEqual([problems, settings.commands[name]], [undefined, text], `${name}: ${text}`);
    }
  }
});

test("a command that needs a shell is refused by name, without its value", () => {
  const inside = BAD_COMMANDS.filter(bit => bit !== "''");
  const wrapped = [...inside.map(bit => `Zq ${bit} x`), ...inside.map(bit => `Zq ${bit}`), ...BAD_COMMANDS, "NAME=1 npm test", "Zq=1 npm test", "npm\ntest", "npm test\n"];
  for (const text of wrapped) {
    assert.equal(commandWords(text), null, JSON.stringify(text));
    for (const name of COMMAND_NAMES) {
      const { settings, problems } = join("home", at(`commands.${name}`, text));
      assert.equal(settings, undefined, JSON.stringify(text));
      assert.equal(problems.length, 1);
      assert.ok(problems[0].startsWith(`home: commands.${name} must be one command`), problems[0]);
      assert.ok(!problems[0].includes("Zq"), problems[0]);
    }
  }
});
