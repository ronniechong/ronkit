import assert from "node:assert/strict";
import { test } from "node:test";
import { checkDraft } from "./draft.mjs";
import { joinSettings } from "./settings.mjs";

const SETTINGS = joinSettings().settings;
const settingsWith = (group, value) => joinSettings({ project: { [group]: value } }).settings;
const security = (...globs) => joinSettings({ project: { review: { alwaysReview: { security: globs } } } }).settings;

const freeze = value => {
  if (value && typeof value === "object") Object.values(value).forEach(freeze);
  return Object.freeze(value);
};

const task = (key, over = {}) => ({
  key, deliverable: "D1", title: `Step ${key}`, about: "A small step", type: "feature", size: "S", risk: "low",
  areas: ["core"], lines: 50, files: [`src/${key.toLowerCase()}.js`], follow: [], doneWhen: ["it works"],
  proveIt: "run the tests", notIncluded: [], decisions: [], blockedBy: [], ...over
});
const make = (tasks = [task("T1")], over = {}) => ({
  milestone: { title: "Sign in", goal: "People can sign in" },
  deliverables: [{ key: "D1", title: "The form", about: "A form" }],
  tasks, questions: [], ...over
});
const after = (key, ...blockers) => task(key, { blockedBy: blockers.map(b => ({ task: b, reason: "needs it" })) });
const run = (draft, settings = SETTINGS, loaded = []) => checkDraft(freeze(structuredClone(draft)), settings, loaded);
const single = (over, ...rest) => run(make([task("T1", over)]), ...rest);
const clone = value => structuredClone(value);
const setAt = (draft, path, value) => {
  const copy = clone(draft);
  const last = path.at(-1);
  const holder = path.slice(0, -1).reduce((o, k) => o[k], copy);
  if (value === undefined) delete holder[last]; else holder[last] = value;
  return copy;
};
const chain = count => make(Array.from({ length: count }, (_, i) => i ? after(`T${i + 1}`, `T${i}`) : task("T1")));

const refuses = (result, label) => {
  assert.deepEqual(Object.keys(result), ["problems"], label);
  assert.ok(result.problems.length > 0 && result.problems.every(p => typeof p === "string" && p), label);
  return result.problems;
};
const passes = (result, label) => {
  assert.equal(result.problems, undefined, `${label}: ${result.problems?.join("; ")}`);
  return result;
};
const warningsOf = (draft, settings) => passes(run(draft, settings), "warnings").warnings;

// Every place that holds a field in the full example, as a list of keys.
const FULL = make([task("T1"), after("T2", "T1")]);
const placesOf = (value, at = []) => Object.entries(value).flatMap(([key, inner]) => {
  const here = [...at, key];
  const next = Array.isArray(inner) ? inner[0] : inner;
  return [here, ...(next && typeof next === "object" ? placesOf(next, Array.isArray(inner) ? [...here, 0] : here) : [])];
});
const PLACES = placesOf(FULL);

test("a plain draft passes and gives its waves, no warnings and nothing raised", () => {
  const draft = make();
  const result = passes(run(draft), "plain");
  assert.deepEqual(Object.keys(result).sort(), ["draft", "raised", "warnings", "waves"]);
  assert.deepEqual(result.draft, draft);
  assert.deepEqual([result.waves, result.warnings, result.raised], [[["T1"]], [], []]);
});

test("every missing field is refused, at every level", () => {
  for (const path of PLACES) refuses(run(setAt(FULL, path, undefined)), `missing ${path.join(".")}`);
});

test("every extra field is refused, at every level, without repeating its name", () => {
  const holders = [[], ["milestone"], ["deliverables", 0], ["tasks", 0], ["tasks", 1, "blockedBy", 0]];
  for (const holder of holders) {
    const copy = clone(FULL);
    holder.reduce((o, k) => o[k], copy).SecretName = 1;
    assert.ok(!JSON.stringify(refuses(run(copy), holder.join("."))).includes("SecretName"));
  }
});

test("wrong types are refused in every field", () => {
  for (const path of PLACES) for (const wrong of [null, 12345, true]) refuses(run(setAt(FULL, path, wrong)), `${path.join(".")} = ${wrong}`);
  for (const [field, wrong] of [
    ["lines", "5"], ["lines", 1.5], ["lines", -1], ["files", "src/a.js"], ["files", [5]], ["areas", "core"], ["areas", [5]],
    ["doneWhen", "x"], ["doneWhen", [5]], ["doneWhen", [""]], ["doneWhen", ["  "]], ["about", ""], ["proveIt", "  "], ["follow", [5]],
    ["type", "epic"], ["type", "Feature"], ["size", "L"], ["size", "s"], ["risk", "medium"], ["risk", "High"],
    ["blockedBy", "T1"], ["blockedBy", [5]], ["notIncluded", [""]], ["decisions", [7]]
  ]) refuses(single({ [field]: wrong }), `${field} = ${JSON.stringify(wrong)}`);
  for (const wrong of [[5], [""], "x"]) refuses(run(make(undefined, { questions: wrong })), "questions");
  for (const wrong of [null, "x", [], 5, undefined]) refuses(run(wrong), `draft = ${wrong}`);
});

test("an empty milestone goal, deliverable or about is refused", () => {
  refuses(run(setAt(make(), ["milestone", "goal"], "")));
  refuses(run(setAt(make(), ["deliverables", 0, "about"], " ")));
  refuses(run(make([])));
  refuses(run(make(undefined, { deliverables: [] })));
});

test("keys are D1 up to D999 and T1 up to T999 only", () => {
  const swap = (d, t) => {
    const draft = make([task(t, { deliverable: d })]);
    draft.deliverables[0].key = d;
    return draft;
  };
  for (const good of ["1", "9", "10", "99", "999"]) passes(run(swap(`D${good}`, `T${good}`)), good);
  for (const bad of ["D0", "D01", "d1", "D1000", "D", "D-1", "D1 ", "T1", "Login", "", 1, null, "D1.5"]) {
    refuses(run(setAt(make(), ["deliverables", 0, "key"], bad)), `deliverable key ${bad}`);
    refuses(run(setAt(make(), ["tasks", 0, "deliverable"], bad)), `task deliverable ${bad}`);
  }
  for (const bad of ["T0", "T01", "t1", "T1000", "T", "T-1", "T1 ", "D1", "Build it", "", 1, null, "T1.5"]) {
    refuses(run(setAt(make(), ["tasks", 0, "key"], bad)), `task key ${bad}`);
    refuses(run(setAt(FULL, ["tasks", 1, "blockedBy", 0, "task"], bad)), `blocker ${bad}`);
  }
});

test("a title is one line of 1 to 200 characters without padding, for the milestone, deliverables and tasks", () => {
  const places = [["milestone", "title"], ["deliverables", 0, "title"], ["tasks", 0, "title"]];
  for (const path of places) {
    passes(run(setAt(make(), path, "a".repeat(200))), "200");
    passes(run(setAt(make(), path, "Two words, with: punctuation é")), "plain text");
    for (const bad of ["", " ", " a", "a ", "a\nb", "a\r\nb", "a\tb", "a\u2028b", "a\u2029b", "a".repeat(201)])
      refuses(run(setAt(make(), path, bad)), `${path.join(".")} ${JSON.stringify(bad)}`);
  }
});

test("areas must be names in small letters", () => {
  for (const good of [[], ["ui"], ["ui", "api-server"], ["a1"]]) passes(single({ areas: good }), good.join());
  for (const bad of ["UI", "Ui", "ui ", " ui", "a b", "a_b", "é", "-a", "", "a\n"]) refuses(single({ areas: [bad] }), bad);
});

test("files may be empty and lines 0 only for research", () => {
  passes(single({ type: "research", files: [], lines: 0 }), "research");
  passes(single({ type: "research", files: ["notes/a.md"], lines: 0 }), "research with a file");
  for (const type of ["feature", "bug", "chore", "docs", "test"]) {
    passes(single({ type, lines: 21 }), type);
    refuses(single({ type, files: [] }), `${type} no files`);
    refuses(single({ type, lines: 0 }), `${type} no lines`);
  }
  refuses(single({ type: "research", lines: -1 }));
  refuses(single({ type: "research", lines: 0.5 }));
});

test("paths are plain names from the top of the repo", () => {
  for (const good of ["src/a.js", "app/[id]/page.js", "app/(auth)/x.js", ".env", "src/.env", "src/", "src", "a.b/c.d", "a~b.js", "+page.js", "a@b.js"])
    passes(single({ files: [good], lines: 50 }), good);
  for (const bad of [
    "src/*.js", "**/a.js", "a?.js", "a\\b.js", "/src/a.js", "./src/a.js", "~/a.js", "~", "../a.js", "src/../a.js", "..", ".", "src/..", "src/./a.js",
    "src//a.js", "//a.js", "src//", " a.js", "a.js ", "\ta.js", "src/a.js\n", "", "/", "./"
  ]) refuses(single({ files: [bad] }), JSON.stringify(bad));
});

test("problems never repeat a title, path, area, key or reason", () => {
  const messy = make([
    task("SecretKey", { title: "SecretTitle\n", areas: ["SecretArea"], files: ["SecretPath/*.js"], deliverable: "SecretDeliverable" }),
    task("T2", { blockedBy: [{ task: "SecretBlocker", reason: "" }], files: ["SecretFolder//a.js"] })
  ], { questions: ["SecretQuestion"] });
  messy.milestone.title = "SecretMilestone ";
  const problems = [
    ...refuses(run(messy)),
    ...refuses(run(make([task("T1", { files: ["SecretFile.js"] }), task("T2", { files: ["secretfile.js"] })]), SETTINGS, [])),
    ...refuses(run(make([task("T1", { deliverable: "D9" })], { questions: ["SecretQuestion"] }), SETTINGS, ["Sign in"])),
    ...refuses(run(setAt(make(), ["milestone", "title"], "Secret Milestone"), SETTINGS, ["secret milestone"]))
  ];
  assert.ok(!/Secret/i.test(problems.join("\n")), problems.join("\n"));
});

test("the most files, lines and checks are allowed, and one more is refused", () => {
  const files = n => Array.from({ length: n }, (_, i) => `src/f${i}.js`);
  const checks = n => Array.from({ length: n }, (_, i) => `check ${i}`);
  const cases = [
    [{ files: files(5) }, { files: files(6) }, /files/],
    [{ lines: 300 }, { lines: 301 }, /lines/],
    [{ doneWhen: checks(5) }, { doneWhen: checks(6) }, /checks/]
  ];
  for (const [fine, over, word] of cases) {
    passes(single(fine), JSON.stringify(Object.keys(fine)));
    assert.match(refuses(single(over)).join("\n"), word);
  }
});

test("the limits follow the settings", () => {
  const files = n => Array.from({ length: n }, (_, i) => `src/f${i}.js`);
  const checks = n => Array.from({ length: n }, (_, i) => `check ${i}`);
  const cases = [
    ["maxFiles", 2, { files: files(2) }, { files: files(3) }],
    ["maxFiles", 8, { files: files(8) }, { files: files(9) }],
    ["maxChangedLines", 100, { lines: 100 }, { lines: 101 }],
    ["maxChangedLines", 1000, { lines: 1000 }, { lines: 1001 }],
    ["maxAcceptance", 2, { doneWhen: checks(2) }, { doneWhen: checks(3) }],
    ["maxAcceptance", 9, { doneWhen: checks(9) }, { doneWhen: checks(10) }]
  ];
  for (const [name, limit, fine, over] of cases) {
    const settings = settingsWith("taskSize", { [name]: limit });
    passes(single(fine, settings), `${name} ${limit}`);
    refuses(single(over, settings), `${name} ${limit} + 1`);
  }
});

test("a limit is checked in each task and the problem names the task", () => {
  const problems = refuses(run(make([task("T1"), task("T2", { lines: 999 }), task("T3", { lines: 998 })])));
  assert.equal(problems.length, 2);
  assert.match(problems[0], /T2/);
  assert.match(problems[1], /T3/);
});

test("test files in many styles do not count as files", () => {
  const tests = [
    "src/a.test.js", "src/a.spec.ts", "src/a_test.go", "tests/test_a.py", "src/test_a.py", "src/FooTest.kt", "src/FooTests.kt",
    "src/test/a/B.java", "src/androidTest/a/B.kt", "src/__tests__/a.js", "a.test.mjs", "test/a.js", "e2e/a.js"
  ];
  const one = settingsWith("taskSize", { maxFiles: 1 });
  passes(single({ files: ["src/main.js", ...tests] }, one), "tests");
  passes(single({ files: tests }, one), "only tests");
  for (const file of tests) passes(single({ files: ["src/main.js", file] }, one), file);
});

test("look-alikes of test files do count as files", () => {
  const one = settingsWith("taskSize", { maxFiles: 1 });
  for (const file of ["src/latest.js", "src/Contest.kt", "src/testing.js", "src/contest/a.js", "src/attest.py", "src/protest_a.js"])
    refuses(single({ files: ["src/main.js", file] }, one), file);
});

test("a key listed twice is refused", () => {
  const twice = make([task("T1"), task("T1", { files: ["src/other.js"] })]);
  assert.match(refuses(run(twice)).join("\n"), /T1/);
  const parents = make();
  parents.deliverables.push({ key: "D1", title: "Again", about: "Again" });
  assert.match(refuses(run(parents)).join("\n"), /D1/);
});

test("a deliverable without tasks is refused", () => {
  const draft = make();
  draft.deliverables.push({ key: "D2", title: "Nothing here", about: "No tasks" });
  assert.match(refuses(run(draft)).join("\n"), /D2/);
});

test("a task in a deliverable that is not listed is refused", () => {
  assert.match(refuses(run(make([task("T1", { deliverable: "D2" })]))).join("\n"), /T1.*D2/);
});

test("a blocker that is unknown, repeated or the task itself is refused", () => {
  assert.match(refuses(run(make([task("T1"), after("T2", "T9")]))).join("\n"), /T9/);
  assert.match(refuses(run(make([task("T1"), after("T2", "T1", "T1")]))).join("\n"), /T2.*T1.*more than once/);
  assert.match(refuses(run(make([after("T1", "T1")]))).join("\n"), /loop/);
});

test("tasks that wait for each other in a loop are refused", () => {
  const two = make([after("T1", "T2"), after("T2", "T1")]);
  const three = make([after("T1", "T3"), after("T2", "T1"), after("T3", "T2")]);
  const hidden = make([task("T1"), after("T2", "T1", "T4"), after("T3", "T2"), after("T4", "T3")]);
  for (const draft of [two, three, hidden]) assert.match(refuses(run(draft)).join("\n"), /loop/);
});

test("a blocker needs a reason", () => {
  for (const reason of ["", "  ", undefined, null, 5]) {
    const draft = make([task("T1"), after("T2", "T1")]);
    if (reason === undefined) delete draft.tasks[1].blockedBy[0].reason; else draft.tasks[1].blockedBy[0].reason = reason;
    refuses(run(draft), `reason ${reason}`);
  }
});

test("two tasks that could run at the same time cannot touch the same file", () => {
  const same = make([task("T1", { files: ["src/a.js"] }), task("T2", { files: ["src/a.js"] })]);
  assert.match(refuses(run(same)).join("\n"), /T1 and T2.*same time/);
  const some = make([task("T1", { files: ["src/x.js", "src/a.js"] }), task("T2", { files: ["src/b.js", "src/a.js"] })]);
  refuses(run(some));
  passes(run(make([task("T1", { files: ["src/a.js"] }), task("T2", { files: ["src/b.js"] })])), "different files");
});

test("the same file in tasks of different waves is refused when neither waits for the other", () => {
  const draft = make([
    task("T1", { files: ["src/one.js"] }),
    task("T2", { files: ["src/shared.js"] }),
    task("T3", { files: ["src/three.js", "src/shared.js"], blockedBy: [{ task: "T1", reason: "needs it" }] })
  ]);
  assert.match(refuses(run(draft)).join("\n"), /T2 and T3/);
  const later = make([
    task("T1", { files: ["src/one.js"] }),
    after("T2", "T1"),
    task("T3", { files: ["src/three.js"] }),
    task("T4", { files: ["src/x.js"], blockedBy: [{ task: "T2", reason: "needs it" }] })
  ]);
  passes(run(later), "unrelated");
});

test("the same file is allowed when one task waits for the other, directly or through others", () => {
  const file = ["src/shared.js"];
  const direct = make([task("T1", { files: file }), after("T2", "T1")]);
  direct.tasks[1].files = file;
  passes(run(direct), "direct");
  const through = make([task("T1", { files: file }), task("T2", { files: ["src/two.js"], blockedBy: [{ task: "T1", reason: "r" }] }),
    task("T3", { files: file, blockedBy: [{ task: "T2", reason: "r" }] })]);
  passes(run(through), "through a third");
  const backwards = make([task("T3", { files: file, blockedBy: [{ task: "T2", reason: "r" }] }), task("T2", { files: ["src/two.js"], blockedBy: [{ task: "T1", reason: "r" }] }), task("T1", { files: file })]);
  passes(run(backwards), "listed backwards");
});

test("a folder overlaps everything in it, with or without a trailing slash", () => {
  const pairs = [
    ["src/", "src/a.js"], ["src", "src/a.js"], ["src/", "src/deep/er/a.js"], ["src/", "src/"], ["src/", "src"], ["src/a", "src/a/b.js"],
    ["src/a/", "src/a/"], ["src/", "src/sub/"]
  ];
  for (const [a, b] of pairs) for (const [x, y] of [[a, b], [b, a]])
    assert.match(refuses(run(make([task("T1", { files: [x] }), task("T2", { files: [y] })])), `${x} ${y}`).join("\n"), /same file/, `${x} ${y}`);
});

test("case and accent form are ignored when comparing files", () => {
  const pairs = [["src/A.js", "src/a.js"], ["SRC/", "src/a.js"], ["src/Café.js", "src/cafe\u0301.js"], ["src/caf\u00e9.js", "src/CAFE\u0301.JS"]];
  for (const [a, b] of pairs) refuses(run(make([task("T1", { files: [a] }), task("T2", { files: [b] })])), `${a} ${b}`);
});

test("names that only start the same do not overlap", () => {
  const pairs = [["src/a", "src/ab"], ["src/a/", "src/ab/c.js"], ["src/a.js", "src/a.jsx"], ["src/a", "src/a.js"], ["src/lib", "src/library/a.js"]];
  for (const [a, b] of pairs) passes(run(make([task("T1", { files: [a] }), task("T2", { files: [b] })])), `${a} ${b}`);
});

test("test files count when looking for the same file", () => {
  refuses(run(make([task("T1", { files: ["src/a.test.js"] }), task("T2", { files: ["src/a.test.js"] })])));
  refuses(run(make([task("T1", { files: ["src/test/A.java"] }), task("T2", { files: ["src/test/"] })])));
});

test("a draft with unanswered questions is refused", () => {
  assert.match(refuses(run(make(undefined, { questions: ["Which colour?"] }))).join("\n"), /question/);
  passes(run(make(undefined, { questions: [] })), "none");
});

test("a milestone that is already loaded is refused, ignoring case", () => {
  for (const loaded of [["Sign in"], ["sign in"], ["SIGN IN"], ["Other", "Sign in"], [" Sign in "]])
    assert.match(refuses(run(make(), SETTINGS, loaded)).join("\n"), /already loaded/, loaded.join());
  for (const loaded of [[], ["Sign"], ["Sign in again"], ["Other"]]) passes(run(make(), SETTINGS, loaded), loaded.join());
});

test("leaving out the loaded milestones throws a TypeError, even for a bad draft", () => {
  for (const loaded of [undefined, null, "Sign in", {}, 5]) {
    assert.throws(() => checkDraft(make(), SETTINGS, loaded), TypeError);
    assert.throws(() => checkDraft({}, SETTINGS, loaded), TypeError);
  }
  assert.throws(() => checkDraft(make(), SETTINGS), TypeError);
});

test("all problems of the content are reported together", () => {
  const draft = make([task("T1", { lines: 999, files: ["src/a.js"] }), task("T2", { files: ["src/a.js"], doneWhen: Array(9).fill("x") })],
    { questions: ["One?", "Two?"] });
  const problems = refuses(run(draft, SETTINGS, ["Sign in"]));
  assert.equal(problems.length, 5);
  for (const word of [/already loaded/, /question/, /T1.*lines/, /T2.*checks/, /T1 and T2/]) assert.match(problems.join("\n"), word);

  const links = make([task("T1", { lines: 999 }), after("T2", "T9"), task("T3", { deliverable: "D4" })], { questions: ["?"] });
  links.deliverables.push({ key: "D2", title: "Empty", about: "None" });
  const more = refuses(run(links, SETTINGS, ["Sign in"]));
  for (const word of [/already loaded/, /question/, /T1.*lines/, /T9/, /D4/, /D2/]) assert.match(more.join("\n"), word);
});

test("all misshapen fields are reported together", () => {
  const draft = make([task("T1", { title: "", lines: "x", areas: ["UI"], files: ["/a.js"], doneWhen: [] })]);
  draft.milestone.goal = "";
  const problems = refuses(run(draft));
  assert.ok(problems.length >= 6, problems.join("\n"));
  for (const word of [/goal/, /title/, /lines/, /areas/, /files/, /doneWhen/]) assert.match(problems.join("\n"), word);
});

test("the word and in a title is warned about, in any case", () => {
  for (const title of ["Read and write", "READ AND WRITE", "Read And write", "Read, and write", "and so on", "Sign in and"]) {
    const warnings = warningsOf(make([task("T1", { title })]));
    assert.equal(warnings.length, 1, title);
    assert.match(warnings[0], /T1.*"and"/);
  }
  for (const title of ["Android app", "Handle errors", "Band of tasks", "Sandy", "Candy-land", "Read & write", "Brand new"])
    assert.deepEqual(warningsOf(make([task("T1", { title })])), [], title);
});

test("a folder instead of files is warned about", () => {
  for (const file of ["src/", "src", "src/ui/", "app/(auth)"]) {
    const warnings = warningsOf(make([task("T1", { files: [file] })]));
    assert.equal(warnings.length, 1, file);
    assert.match(warnings[0], /T1\.files\[0\].*folder/);
  }
  const second = warningsOf(make([task("T1", { files: ["src/a.js", "src/b/"] })]));
  assert.match(second.join(), /T1\.files\[1\]/);
  for (const file of ["src/a.js", ".env", "src/.env", "Makefile.in", "app/[id]/page.js"]) assert.deepEqual(warningsOf(make([task("T1", { files: [file] })])), [], file);
});

test("a chain of more than four tasks is warned about, and names the chain", () => {
  assert.deepEqual(warningsOf(chain(4)), []);
  const five = warningsOf(chain(5));
  assert.equal(five.length, 1);
  assert.match(five[0], /5 tasks.*T1 -> T2 -> T3 -> T4 -> T5/);
  assert.match(warningsOf(chain(7))[0], /7 tasks.*T1 -> T2 -> T3 -> T4 -> T5 -> T6 -> T7/);
  const wide = make(Array.from({ length: 9 }, (_, i) => task(`T${i + 1}`)));
  assert.deepEqual(warningsOf(wide), []);
  const fan = make([task("T1"), ...Array.from({ length: 8 }, (_, i) => after(`T${i + 2}`, "T1"))]);
  assert.deepEqual(warningsOf(fan), []);
  const longer = make([...chain(5).tasks, ...Array.from({ length: 4 }, (_, i) => task(`T${i + 6}`))]);
  assert.match(warningsOf(longer)[0], /T1 -> T2 -> T3 -> T4 -> T5/);
});

test("one tiny change is warned about", () => {
  const cases = [
    [{ lines: 20 }, true], [{ lines: 21 }, false], [{ lines: 1 }, true],
    [{ lines: 20, files: ["src/a.js", "src/b.js"] }, false],
    [{ lines: 20, files: ["src/a.js", "src/a.test.js", "tests/test_a.py"] }, true],
    [{ lines: 20, files: ["src/a.test.js"] }, true],
    [{ lines: 20, files: ["src/a.js", "src/latest.js"] }, false],
    [{ lines: 20, type: "research", files: ["notes/a.md"] }, false], [{ lines: 0, type: "research", files: [] }, false],
    [{ lines: 20, type: "docs" }, true], [{ lines: 21, type: "docs" }, false]
  ];
  for (const [over, warned] of cases) {
    const warnings = warningsOf(make([task("T1", over)]));
    assert.deepEqual(warnings.length, warned ? 1 : 0, JSON.stringify(over));
    if (warned) assert.match(warnings[0], /T1.*tiny/);
  }
});

test("every kind of warning is given together, and a refused draft has none", () => {
  const warnings = warningsOf(make([task("T1", { title: "Read and write", files: ["src/"], lines: 5 })]));
  assert.equal(warnings.length, 3);
  assert.equal(run(make([task("T1", { title: "A and B", lines: 9999 })])).warnings, undefined);
});

test("a file that could match a security pattern makes the risk high, and is listed in raised", () => {
  const settings = security("src/auth/**", "**/*.pem", ".env");
  const hit = ["src/auth/login.js", "src/auth/deep/er/x.js", "keys/server.pem", "a.pem", ".env", "SRC/AUTH/login.js"];
  for (const file of hit) {
    const result = passes(run(make([task("T1", { files: [file] })]), settings), file);
    assert.deepEqual(result.raised, ["T1"], file);
    assert.equal(result.draft.tasks[0].risk, "high", file);
  }
  for (const file of ["src/ui/login.js", "src/authentic.js", "docs/readme.md", "src/.environment"]) {
    const result = passes(run(make([task("T1", { files: [file] })]), settings), file);
    assert.deepEqual([result.raised, result.draft.tasks[0].risk], [[], "low"], file);
  }
});

test("a folder that could contain a security match is raised too", () => {
  const settings = security("src/auth/**", "config/*.pem");
  for (const file of ["src/", "src", "src/auth/", "src/auth", "config/", "config"]) {
    const result = passes(run(make([task("T1", { files: [file] })]), settings), file);
    assert.deepEqual(result.raised, ["T1"], file);
  }
  for (const file of ["src/ui/", "docs/", "src/authors/", "config/sub/"]) {
    assert.deepEqual(passes(run(make([task("T1", { files: [file] })]), settings), file).raised, [], file);
  }
  assert.deepEqual(passes(run(make([task("T1", { files: ["src/"] })]), security("**/*.pem")), "any depth").raised, ["T1"]);
});

test("nothing is raised when no security pattern is set", () => {
  const result = passes(run(make([task("T1", { files: ["src/auth/login.js", ".env", "src/"] })])), "defaults");
  assert.deepEqual([result.raised, result.draft.tasks[0].risk], [[], "low"]);
});

test("only the tasks with a match are raised, and a high risk is never lowered or listed", () => {
  const settings = security("src/auth/**");
  const draft = make([
    task("T1", { files: ["src/auth/a.js"] }), task("T2", { files: ["src/ui/a.js"] }),
    task("T3", { files: ["src/auth/b.js"], risk: "high" }), task("T4", { files: ["src/ui/b.js"], risk: "high" })
  ]);
  const result = passes(run(draft, settings), "mixed");
  assert.deepEqual(result.raised, ["T1"]);
  assert.deepEqual(result.draft.tasks.map(t => t.risk), ["high", "low", "high", "high"]);
});

test("the draft passed in is never changed, and the result is a copy", () => {
  const draft = freeze(make([task("T1", { files: ["src/auth/a.js"] }), after("T2", "T1")]));
  const before = JSON.stringify(draft);
  const result = checkDraft(draft, security("src/auth/**"), freeze(["Other"]));
  assert.equal(result.draft.tasks[0].risk, "high");
  assert.equal(draft.tasks[0].risk, "low");
  assert.equal(JSON.stringify(draft), before);
  assert.notEqual(result.draft, draft);
  assert.notEqual(result.draft.tasks[0], draft.tasks[0]);
  assert.equal(Object.isFrozen(result.draft), false);
  refuses(checkDraft(freeze(make([task("T1", { lines: 9999 })])), freeze(structuredClone(SETTINGS)), freeze([])));
});

test("waves are lists of keys, one more than the highest wave among the blockers", () => {
  const cases = [
    ["one task", [task("T1")], [["T1"]]],
    ["side by side", [task("T1"), task("T2"), task("T3")], [["T1", "T2", "T3"]]],
    ["a chain", [task("T1"), after("T2", "T1"), after("T3", "T2"), after("T4", "T3"), after("T5", "T4")], [["T1"], ["T2"], ["T3"], ["T4"], ["T5"]]],
    ["a diamond", [task("T1"), after("T2", "T1"), after("T3", "T1"), after("T4", "T2", "T3")], [["T1"], ["T2", "T3"], ["T4"]]],
    ["a long way round", [task("T1"), after("T2", "T1"), after("T3", "T2"), after("T4", "T1", "T3"), after("T5", "T1")], [["T1"], ["T2", "T5"], ["T3"], ["T4"]]],
    ["a wide start", [task("T1"), task("T2"), after("T3", "T1", "T2"), after("T4", "T2")], [["T1", "T2"], ["T3", "T4"]]]
  ];
  for (const [name, tasks, waves] of cases) assert.deepEqual(passes(run(make(tasks)), name).waves, waves, name);
});

test("waves are correct when the tasks are listed out of order", () => {
  const [t1, t2, t3, t4] = [task("T1"), after("T2", "T1"), after("T3", "T1"), after("T4", "T2", "T3")];
  for (const order of [[t4, t3, t2, t1], [t3, t4, t1, t2], [t2, t1, t4, t3], [t4, t1, t2, t3]]) {
    const { waves } = passes(run(make(order)), order.map(t => t.key).join());
    assert.deepEqual(waves.map(w => [...w].sort()), [["T1"], ["T2", "T3"], ["T4"]], order.map(t => t.key).join());
  }
  const listed = passes(run(make([t3, t1, t2, t4])), "order").waves;
  assert.deepEqual(listed, [["T1"], ["T3", "T2"], ["T4"]]);
});

// The plan of the first factory build: eleven tasks, each with its own tests.
const SCRIPTS = "plugins/factory/scripts";
const part = (name, lines, extra = {}) => ({
  files: [`${SCRIPTS}/${name}.mjs`, `${SCRIPTS}/${name}.test.mjs`], lines, ...extra
});
const needs = (reason, ...tasks) => tasks.map(t => ({ task: t, reason }));
const PROVE = `node --test ${SCRIPTS}/*.test.mjs`;
const FIXTURE_TASKS = [
  task("T1", {
    title: "The factory plugin is checked on every pull request into `factory`", type: "chore", size: "M", areas: ["ci"], lines: 120,
    about: "Pull requests into the factory branch run the same checks as pull requests into main.",
    files: [
      "plugins/factory/.claude-plugin/plugin.json", `${SCRIPTS}/plugin.test.mjs`, ".claude-plugin/marketplace.json",
      ".github/workflows/validate.yml", "README.md", "CLAUDE.md"
    ],
    doneWhen: [
      "checks run for pull requests into `main` and `factory`, on Node 22",
      "the tests of both plugins run",
      "the release job still runs only for `main`",
      "the `metadata.version` check applies only to pull requests into `main`",
      "`CLAUDE.md` says work on `factory` raises versions once, in the final pull request"
    ],
    proveIt: "a pull request into `factory` passes, and no release appears", notIncluded: ["any skill or command"]
  }),
  task("T2", {
    title: "Tasks, actions, answers and script results have checked shapes", size: "M", areas: ["core"], ...part("shapes", 300),
    about: "Each shape accepts a good example and refuses anything else by name.",
    follow: ["the style of `plugins/documents/scripts/pathfinder/`"], proveIt: PROVE,
    doneWhen: ["each shape accepts a good example", "missing, wrong and extra fields are refused by name", "loops and unknown blockers are refused"],
    notIncluded: ["contradictions between answers (T5)"], blockedBy: needs("needs the folder", "T1")
  }),
  task("T3", {
    title: "Only allowed moves happen", size: "M", ...part("moves", 280), about: "A table of the allowed moves, and nothing else.",
    doneWhen: ["every row of the moves table is tested", "every other pair of event and step is refused", "the limit rule and attempts work as written"],
    proveIt: PROVE, notIncluded: ["breaker rules (T7)"], blockedBy: needs("needs the task shape", "T2")
  }),
  task("T4", {
    title: "The right reviewers are chosen for each round", ...part("reviewers", 150), about: "Chooses which reviewers run in a round.",
    doneWhen: ["round 1, later rounds and the last try each match the rules", "the quick pass cannot be turned off"],
    proveIt: PROVE, blockedBy: needs("needs the task shape", "T2")
  }),
  task("T5", {
    title: "Contradictory answers are refused", size: "M", ...part("answers", 280), about: "Refuses answers that contradict themselves or the task.",
    doneWhen: ["every contradiction listed is refused", "findings get ids", "the past-limit rule spares Security and the last try"],
    proveIt: PROVE, blockedBy: needs("needs the answer shapes", "T2")
  }),
  task("T6", {
    title: "The next task is always chosen in the same order", ...part("next-task", 160), about: "Lists what can be worked on now, best first.",
    doneWhen: ["the order matches the rules", "blocked, stopped and paused cases return a named cause"],
    proveIt: PROVE, blockedBy: needs("needs the task shape", "T2")
  }),
  task("T7", {
    title: "The circuit breaker trips when more tries will not help", size: "M", ...part("breaker", 250), about: "Stops a task or a run that is going nowhere.",
    doneWhen: [
      "every breaker row is tested at, below and above its limit",
      "waiting for usage, sleep and declined findings do not trip it"
    ],
    proveIt: PROVE, decisions: ["the history of earlier failures is a separate input, because the task shape does not store it"],
    blockedBy: needs("needs the task shape", "T2")
  }),
  task("T8", {
    title: "Recovery lists the right corrections", size: "M", ...part("recover", 260), about: "Lists what to correct after a crash.",
    doneWhen: [
      "every recovery row is tested", "an undone merge is not taken for a finished one", "running it twice changes nothing more"
    ],
    proveIt: PROVE, blockedBy: needs("needs the task shape", "T2")
  }),
  task("T9", {
    title: "One function turns a state and a result into the next actions", size: "M", lines: 300,
    about: "Joins the moves, reviewers, answers, order, breaker and recovery into one step.",
    files: [`${SCRIPTS}/engine.mjs`, `${SCRIPTS}/moves.mjs`, `${SCRIPTS}/engine.test.mjs`],
    doneWhen: ["the rules for handing out work hold", "one task runs from Ready to Done with pretend results"], proveIt: PROVE,
    decisions: ["the caller supplies the new code version when the Builder finishes"],
    blockedBy: ["T3", "T4", "T5", "T6", "T7", "T8"].map(t => ({ task: t, reason: "joins it" }))
  }),
  task("T10", {
    title: "1,000 simulated milestones pass the gates", size: "M", type: "test", areas: ["test"], lines: 300,
    about: "Runs a thousand pretend milestones through the engine, and checks them with separate code.",
    files: [`${SCRIPTS}/simulate.test.mjs`, `${SCRIPTS}/simulate/milestone.mjs`, `${SCRIPTS}/simulate/checker.mjs`],
    doneWhen: [
      "the first three gates pass", "the checker shares no code with the rules", "seeds are printed", "it takes under a minute in the automatic checks"
    ],
    proveIt: PROVE, blockedBy: needs("runs it", "T9")
  }),
  task("T11", {
    title: "Every safety rule broken on purpose is caught", type: "test", areas: ["test"], lines: 150,
    about: "Each safety rule has a broken version that the simulations catch.",
    files: [`${SCRIPTS}/broken-rules.test.mjs`], doneWhen: ["each condition of the safety gate has a broken version that the simulations catch"],
    proveIt: PROVE, blockedBy: needs("uses the simulations", "T10")
  })
];

test("the plan of eleven tasks passes, with its waves and exact warnings", () => {
  const draft = make(FIXTURE_TASKS);
  draft.milestone = { title: "Core of the build loop", goal: "The rules of the loop are written and tested before any agent runs" };
  const result = passes(run(draft), "plan");
  assert.deepEqual(result.waves, [["T1"], ["T2"], ["T3", "T4", "T5", "T6", "T7", "T8"], ["T9"], ["T10"], ["T11"]]);
  assert.deepEqual(result.raised, []);
  assert.deepEqual(result.warnings, [
    'T2 has "and" in its title, so it may be two tasks',
    'T9 has "and" in its title, so it may be two tasks',
    "6 tasks wait for each other in a row: T1 -> T2 -> T3 -> T9 -> T10 -> T11"
  ]);
});

test("in the plan, the tasks that change the same file wait for each other", () => {
  const touching = file => FIXTURE_TASKS.filter(t => t.files.includes(file)).map(t => t.key);
  assert.deepEqual(touching(`${SCRIPTS}/moves.mjs`), ["T3", "T9"]);
  assert.deepEqual(FIXTURE_TASKS.find(t => t.key === "T9").blockedBy.map(b => b.task), ["T3", "T4", "T5", "T6", "T7", "T8"]);
  const noWait = FIXTURE_TASKS.map(t => t.key === "T9" ? { ...t, blockedBy: t.blockedBy.filter(b => b.task !== "T3") } : t);
  assert.match(refuses(run(make(noWait))).join("\n"), /T3 and T9/);
});
