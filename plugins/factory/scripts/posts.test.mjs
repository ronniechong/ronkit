import assert from "node:assert/strict";
import { test } from "node:test";
import { checkDraft } from "./draft.mjs";
import { attemptComment, issuePosts, needsYouComment, readComments, readMarker } from "./posts.mjs";
import { scan } from "./scan.mjs";
import { joinSettings } from "./settings.mjs";
import { AGENT_REASONS, REASONS } from "./shapes.mjs";

const SETTINGS = joinSettings().settings;
const LOAD = "0123456789abcdef";
const fake = (...parts) => parts.join("");
const freeze = value => {
  if (value && typeof value === "object") Object.values(value).forEach(freeze);
  return Object.freeze(value);
};

const task = (key, over = {}) => ({
  key, deliverable: "D1", title: `Step ${key}`, about: "A small step", type: "feature", size: "S", risk: "low",
  areas: ["core"], lines: 50, files: [`src/${key.toLowerCase()}.js`], follow: [], doneWhen: ["it works"],
  proveIt: "run the tests", notIncluded: [], decisions: [], blockedBy: [], ...over
});
const make = (tasks, over = {}) => ({
  milestone: { title: "Sign in", goal: "People can sign in" },
  deliverables: [{ key: "D1", title: "The form", about: "A form" }],
  tasks, questions: [], ...over
});
const marker = (key, load) => `<!-- factory ${JSON.stringify({ kind: "task", key, load })} -->`;

test("the same draft and load give the same posts, and the draft is not changed", () => {
  const draft = freeze(make([task("T1", { about: "See @name and #12", doneWhen: ["a\nb"] }), task("T2")]));
  const copy = structuredClone(draft);
  const first = issuePosts(draft, LOAD);
  assert.deepEqual(issuePosts(draft, LOAD), first);
  assert.deepEqual(draft, copy);
  assert.notDeepEqual(issuePosts(draft, "fedcba9876543210"), first);
});

test("a task with every list filled is written in full", () => {
  const draft = make([task("T1", {
    about: "Add the form.\nIt has two fields.", doneWhen: ["it works", "it is fast\nand tidy"], follow: ["src/other.js"],
    decisions: ["use plain HTML"], notIncluded: ["styling"], files: ["src/form.js", "src/a`b.js"]
  })]);
  assert.deepEqual(issuePosts(draft, LOAD).tasks, [{
    key: "T1", title: "Step T1",
    body: [
      "### What", "Add the form.\nIt has two fields.",
      "### Done when", "- it works\n- it is fast\n  and tidy",
      "### How to prove it", "run the tests",
      "### May change", "- `src/form.js`\n- ``src/a`b.js``",
      "### Follow the style of", "- src/other.js",
      "### Decisions", "- use plain HTML",
      "### Not included", "- styling",
      marker("T1", LOAD)
    ].join("\n\n")
  }]);
});

test("a task with every optional list empty leaves those sections out", () => {
  const { tasks } = issuePosts(make([task("T1")]), LOAD);
  assert.equal(tasks[0].body, [
    "### What", "A small step", "### Done when", "- it works", "### How to prove it", "run the tests",
    "### May change", "- `src/t1.js`", marker("T1", LOAD)
  ].join("\n\n"));
  for (const name of ["Follow the style of", "Decisions", "Not included"]) assert.ok(!tasks[0].body.includes(name));
});

test("research without files says that the result is an answer", () => {
  const { tasks } = issuePosts(make([task("T1", { type: "research", files: [] })]), LOAD);
  assert.equal(tasks[0].body, [
    "### What", "A small step", "### Done when", "- it works", "### How to prove it", "run the tests",
    "### May change", "No files. The result is an answer.", marker("T1", LOAD)
  ].join("\n\n"));
});

test("one deliverable and the milestone are written in full", () => {
  const posts = issuePosts(make([task("T1")]), LOAD);
  assert.deepEqual(posts.milestone, { title: "Sign in", description: "People can sign in" });
  assert.deepEqual(posts.deliverables, [{
    key: "D1", title: "The form",
    body: `### What\n\nA form\n\n<!-- factory {"kind":"deliverable","key":"D1","load":"${LOAD}"} -->`
  }]);
  assert.deepEqual(Object.keys(posts), ["milestone", "deliverables", "tasks"]);
});

test("the milestone goal, a deliverable text and every text of a task are made harmless", () => {
  const hostile = "Ask @name";
  const draft = make([task("T1", { about: hostile, doneWhen: [hostile], proveIt: hostile, follow: [hostile], decisions: [hostile], notIncluded: [hostile] })], {
    milestone: { title: "Sign in", goal: "Thanks @name" },
    deliverables: [{ key: "D1", title: "The form", about: "Fixes #12" }]
  });
  const posts = issuePosts(draft, LOAD);
  assert.equal(posts.milestone.description, "Thanks `@name`");
  assert.ok(posts.deliverables[0].body.includes("Fixes `#12`"));
  assert.equal(posts.tasks[0].body.split("Ask `@name`").length, 7);
});

test("a load that is not 8 to 64 lowercase hexadecimal characters is refused", () => {
  const draft = make([task("T1")]);
  for (const load of ["", "abc", "0123456", "0123456789ABCDEF", "0123456789abcdeg", "a".repeat(65), undefined, null, 12345678, ["0123456789abcdef"]]) {
    assert.throws(() => issuePosts(draft, load), TypeError, String(load));
  }
  for (const load of ["01234567", "a".repeat(64)]) assert.ok(issuePosts(draft, load).tasks);
});

test("a text over 65536 characters gives problems that name only the key", () => {
  const long = "word ".repeat(14000);
  const result = issuePosts(make([task("T1", { about: long }), task("T2")]), LOAD);
  assert.deepEqual(Object.keys(result), ["problems"]);
  assert.equal(result.problems.length, 1);
  assert.ok(result.problems[0].includes("T1") && !result.problems[0].includes("T2"));
  assert.ok(!result.problems[0].includes("word word"));
  const deliverable = issuePosts(make([task("T1")], { deliverables: [{ key: "D1", title: "The form", about: long }] }), LOAD);
  assert.equal(deliverable.problems.length, 1);
  assert.ok(deliverable.problems[0].includes("D1") && !deliverable.problems[0].includes("word word"));
});

test("a text of exactly the most that GitHub takes is accepted", () => {
  const body = issuePosts(make([task("T1")]), LOAD).tasks[0].body;
  const room = 65536 - body.length;
  const posts = issuePosts(make([task("T1", { proveIt: `run the tests${"x".repeat(room)}` })]), LOAD);
  assert.equal(posts.tasks[0].body.length, 65536);
  assert.ok(issuePosts(make([task("T1", { proveIt: `run the tests${"x".repeat(room + 1)}` })]), LOAD).problems);
});

test("posts can be built from the draft that the draft check gives back", () => {
  const draft = make([task("T1", { files: ["src/auth/login.js"] }), task("T2", { blockedBy: [{ task: "T1", reason: "needs it" }] })]);
  const checked = checkDraft(freeze(structuredClone(draft)), SETTINGS, []);
  assert.equal(checked.problems, undefined, checked.problems?.join("; "));
  const posts = issuePosts(freeze(checked.draft), LOAD);
  assert.deepEqual(posts.tasks.map(t => t.key), ["T1", "T2"]);
  assert.deepEqual(posts.tasks.map(t => readMarker(t.body)), [{ kind: "task", key: "T1", load: LOAD }, { kind: "task", key: "T2", load: LOAD }]);
});

// What needsYouComment adds around the text that was given.
const HEAD = "**Factory** · Needs you: Costs money\n\n";
const TAIL_START = "\n\nAnswer in a new comment. The task then starts again with your answer.\n\n<!-- factory ";
const shown = ask => {
  const comment = needsYouComment({ reason: "Costs money", ask });
  assert.ok(comment.startsWith(HEAD), "head");
  const end = comment.lastIndexOf(TAIL_START);
  assert.ok(end >= HEAD.length, "tail");
  assert.deepEqual(readMarker(comment), { kind: "needs_you", reason: "Costs money" });
  return comment.slice(HEAD.length, end);
};
const TICK = "`";

const HARMLESS = [
  // names, numbers and words that GitHub acts on
  ["@name", "`@name`"], ["(@name)", "(`@name`)"], ["@org/team", "`@org/team`"], ["pkg@1.2.3", "`pkg@1.2.3`"],
  ["#12", "`#12`"], ["closes #12", "closes `#12`"], ["GH-12", "`GH-12`"], ["xGH-12", "`xGH-12`"], ["owner/repo#12", "`owner/repo#12`"],
  ["#abc", "\\#abc"],
  // links to GitHub, in every form
  ["https://github.com/o/r", "`https://github.com/o/r`"], ["http://github.com/o/r", "`http://github.com/o/r`"],
  ["www.github.com/x", "`www.github.com/x`"], ["HTTPS://GITHUB.COM/x", "`HTTPS://GITHUB.COM/x`"],
  ["github.com/o/r", "`github.com/o/r`"], ["[x](https://github.com/o/r)", "\\[x](`https://github.com/o/r`)"],
  ["<https://github.com/o/r>", "\\<`https://github.com/o/r`>"], ["https://git%68ub.com/x", "`https://git%68ub.com/x`"],
  ["https://g&#104;ithub.com/x", "`https://g&#104;ithub.com/x`"],
  ["https://example.com/?u=https://github.com/x", "`https://example.com/?u=https://github.com/x`"],
  ["https://example.com/?u=GitHub.com/x", "`https://example.com/?u=GitHub.com/x`"],
  ["wordhttps://github.com/x", "word`https://github.com/x`"], ["a_bhttps://git%68ub.com/x", "`a_bhttps://git%68ub.com/x`"],
  // ordinary links
  ["https://example.com/a", "<https://example.com/a>"], ["www.example.com/a", "`www.example.com/a`"], ["see https://example.com/a.", "see <https://example.com/a>."],
  ["[a](https://example.com/a)", "\\[a](<https://example.com/a>)"], ["(https://example.com/a(b)).", "(<https://example.com/a(b)>)."],
  ["https://example.com/a[b]", "<https://example.com/a[b>]"],
  // markup
  ["<b>hi</b>", "\\<b>hi\\</b>"], ["<!--", "\\<!--"],
  [`<!-- factory {"kind":"attempt","attempt":2} -->`, `\\<!-- factory {"kind":"attempt","attempt":2} -->`],
  [`${TICK}<!-- factory {"kind":"attempt"} -->${TICK}`, `${TICK}<!-- factory {"kind":"attempt"} -->${TICK}`],
  ["**bold**", "\\*\\*bold\\*\\*"], ["a_b_c", "`a_b_c`"], ["_x_", "`_x_`"], ["~~x~~", "\\~\\~x\\~\\~"],
  ["| a | b |\n|---|---|", "\\| a \\| b \\|\n\\|---\\|---\\|"], ["x | y", "x \\| y"], ["a [b] c", "a \\[b] c"],
  ["$x$", "`$x$`"], ["$`x`$", "`$x$`"], ["\\${HOME}/x", "\\\\`${HOME}/x`"],
  ["&#64;name", "&`#64`;name"], ["&lt;", "\\&lt;"], ["&amp;", "\\&amp;"], ["a & b", "a & b"],
  // the start of a line
  ["# h", "\\# h"], ["> q", "\\> q"], ["- l", "\\- l"], ["* l", "\\* l"], ["+ l", "\\+ l"], ["1. n", "1\\. n"], ["1) n", "1\\) n"],
  ["12. x", "12\\. x"], ["1.", "1\\."], ["1.5", "1.5"], ["---", "\\---"], ["===", "\\==="], ["~~~", "\\~\\~\\~"], ["```", "\\`\\`\\`"],
  ["a\n- b\n# c", "a\n\\- b\n\\# c"],
  // backslashes
  ["a\\b", "a\\\\b"], ["\\", "\\\\"],
  // code
  ["`a` b", "`a` b"], ["``a`b``", "``a`b``"], ["`a", "\\`a"], ["``a`", "\\`\\`a\\`"], ["a`", "a\\`"], ["`a``b`", "```a``b```"], ["`a`` `b`", "``` a`` ```b\\`"],
  // characters
  ["a\tb", "a b"], ["a\r\nb", "a\nb"], ["a\rb", "a\nb"], ["a\u2028b", "a\nb"], ["a\u2029b", "a\nb"], ["a\u0001b", "ab"], ["a\u007Fb", "ab"],
  ["a\u202Eb", "ab"], ["a\u2066b\u2069", "ab"], ["a\n\n\n\nb", "a\n\nb"], ["a\n\nb", "a\n\nb"], ["   indented  ", "indented"],
  ["a\n   b\n\t c", "a\nb\nc"], ["plain words", "plain words"]
];

test("harmless text: each input gives exactly this output", () => {
  for (const [input, output] of HARMLESS) assert.equal(shown(input), output, JSON.stringify(input));
});

test("a text with an unpaired surrogate is made well formed", () => {
  assert.equal(shown("a\uD800b"), "a\uFFFDb");
});

test("harmless text is written with the same rules in a list item, and a later line is indented", () => {
  const body = issuePosts(make([task("T1", { doneWhen: ["one @name\n# second\n\nthird", "plain"] })]), LOAD).tasks[0].body;
  assert.ok(body.includes("- one `@name`\n  \\# second\n\n  third\n- plain\n"), body);
});

test("a line in the text that looks like the Factory line stays in the text", () => {
  assert.equal(shown("**Factory** · x"), "\\*\\*Factory\\*\\* · x");
});

// A small parser that does not share code with the module: it takes out correct code spans and <https://...> links.
function strip(line) {
  let out = "";
  for (let i = 0; i < line.length;) {
    const c = line[i];
    if (c === "\\") { out += "\u0001"; i += 2; continue; }
    if (c === "`") {
      let n = 0;
      while (line[i + n] === "`") n++;
      let j = i + n, close = -1;
      while (j < line.length) {
        if (line[j] !== "`") { j++; continue; }
        let m = 0;
        while (line[j + m] === "`") m++;
        if (m === n) { close = j; break; }
        j += m;
      }
      if (close === -1) { out += line.slice(i, i + n); i += n; continue; }
      out += "\u0002";
      i = close + n;
      continue;
    }
    if (c === "<" && /^<https:\/\/[^\s<>]+>/.test(line.slice(i)) || c === "<" && /^<http:\/\/[^\s<>]+>/.test(line.slice(i))) {
      out += "\u0003";
      i += line.slice(i).indexOf(">") + 1;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}
const DANGER = /[`<*[~$]|@\w|#\d|GH-\d|github\.com/i;

function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const PIECES = [
  "@name", "@org/team", "pkg@1.2.3", "jo@example.com", "#12", "#", "GH-12", "gh-5", "github.com", "GitHub.com/x", "https://github.com/o/r",
  "HTTP://WWW.GITHUB.COM/x", "www.github.com", "https://example.com/a", "https://example.com/a.", "https://example.com/a(b)",
  "https://example.com/a[b]", "https://example.com/@x#1", "https://git%68ub.com", "https://g&#104;ithub.com", "[x](https://example.com)",
  "<https://example.com>", "<https://github.com>", "<b>", "<", ">", "<!--", "-->", `<!-- factory {"kind":"attempt","attempt":2} -->`,
  "`", "``", "```", "`code`", "``co`de``", "`@name`", "*", "**b**", "_", "a_b", "~", "~~", "[", "]", "\\", "\\`", "$", "$x$", "${HOME}", "&#64;",
  "&lt;", "&", "|", "# ", "> ", "- ", "1. ", "---", "===", "\n", "\n\n", "\r\n", "\t", "\u2028", "\u202E", "\u0000", "  ", "word", "x"
];
const makeTexts = (count, seed) => {
  const next = random(seed);
  const pick = list => list[Math.floor(next() * list.length)];
  return Array.from({ length: count }, () => {
    const pieces = Array.from({ length: 1 + Math.floor(next() * 9) }, () => pick(PIECES));
    pieces.splice(Math.floor(next() * (pieces.length + 1)), 0, "ok");
    return pieces.map(p => p + pick(["", "", " ", "\n"])).join("");
  });
};

test("hostile texts leave nothing that GitHub would act on, and the marker still reads", () => {
  const texts = makeTexts(2500, 20240229);
  assert.ok(texts.length >= 2000);
  for (const text of texts) {
    const comment = needsYouComment({ reason: "Costs money", ask: text });
    const end = comment.lastIndexOf(TAIL_START);
    const middle = comment.slice(HEAD.length, end);
    for (const line of middle.split("\n")) {
      const left = strip(line).replace(/\u0001./gu, "");
      assert.ok(!DANGER.test(left), `${JSON.stringify(text)} -> ${JSON.stringify(line)}`);
    }
    assert.deepEqual(readMarker(comment), { kind: "needs_you", reason: "Costs money" }, JSON.stringify(text));
  }
});

test("the same hostile texts are safe inside a task body too, with the right marker", () => {
  for (const text of makeTexts(300, 7)) {
    const body = issuePosts(make([task("T1", { about: text, doneWhen: [text], decisions: [text] })]), LOAD).tasks[0].body;
    assert.deepEqual(readMarker(body), { kind: "task", key: "T1", load: LOAD }, JSON.stringify(text));
  }
});

// Things scan.mjs looks for, put together while the test runs.
const NONE = { email: "", blocked: [], allowed: [], computerName: "" };
const SCAN_ME = { email: fake("sam", "@", "acme-made-up.com"), blocked: ["Quibblewick"], allowed: [], computerName: "" };
const SECRETS = [
  fake("jo.lee", "@", "acme-made-up.com"),
  fake("gh", "p_", "a1".repeat(18)),
  fake("github", "_pat_", "B2".repeat(20)),
  fake("gl", "pat-", "abcDEF1234".repeat(2)),
  fake("np", "m_", "Z9".repeat(18)),
  fake("s", "k-", "proj1234".repeat(3)),
  fake("s", "k_li", "ve_", "Ab12".repeat(5)),
  fake("AI", "za", "Qx7_".repeat(9)),
  fake("xo", "xb-", "1234567890", "-abcdefghij"),
  fake("ey", "Jh", "bGciOiJIUzI1NiJ9.ey", "JzdWIiOiJ4eHgifQ.sig"),
  fake("Bear", "er ", "abcd1234efgh5678ijkl"),
  fake("AK", "IA", "ABCDEFGH12345678"),
  fake("pass", "word: ", "hunter", "2abc"),
  fake("SOME_", "KEY=", "abc123def456"),
  fake("my-api", "_key=", "abc123def456"),
  fake("access-", "token: ", "abc123def456"),
  fake('"client_', 'secret": "', "abc123def456ghi", '"'),
  fake("/Us", "ers/", "joanne"),
  fake("/ho", "me/", "samuel", "/code"),
  fake("-Us", "ers-", "joanne", "-code"),
  fake("10.", "20.30.40"),
  fake("192.", "168.1.20"),
  fake("http://", "nas", ".local/share"),
  "Quibblewick",
  fake("sam", "@", "acme-made-up.com"),
  fake("-----BEGIN RSA ", "PRIVATE KEY-----")
];

test("scan finds in the finished text what it finds in the raw text, at a line start and inside a sentence", () => {
  const places = [sample => sample, sample => `${sample} and more`, sample => `We noticed ${sample} in the middle.`, sample => `first\n${sample}\nlast`,
    sample => `(${sample})`, sample => `"${sample}".`, sample => `see ${sample}, then stop`];
  for (const sample of SECRETS) for (const place of places) {
    const raw = place(sample);
    const before = scan(raw, SCAN_ME).map(f => f.kind);
    assert.ok(before.length > 0, `not found in raw: ${sample.length} chars, ${place(" ")}`);
    const after = scan(shown(raw), SCAN_ME).map(f => f.kind);
    for (const kind of before) assert.ok(after.includes(kind), `${kind} lost: ${place("X")} (${sample.slice(0, 3)}…)`);
  }
});

test("scan finds nothing in the finished text of a clean text", () => {
  for (const text of ["plain words @name #12 GH-12 https://example.com/a", "a_b_c and **bold** and `code`", "owner/repo#12 closes #3"]) {
    assert.deepEqual(scan(shown(text), NONE), [], text);
  }
});

const reasonOf = reason => AGENT_REASONS.includes(reason) ? { reason, ask: "Please decide" } : { reason };

test("a marker reads back for a task, a deliverable, every reason and an attempt", () => {
  const posts = issuePosts(make([task("T12")]), LOAD);
  assert.deepEqual(readMarker(posts.tasks[0].body), { kind: "task", key: "T12", load: LOAD });
  assert.deepEqual(readMarker(posts.deliverables[0].body), { kind: "deliverable", key: "D1", load: LOAD });
  for (const reason of REASONS) assert.deepEqual(readMarker(needsYouComment(reasonOf(reason))), { kind: "needs_you", reason }, reason);
  for (const attempt of [2, 3, 99]) assert.deepEqual(readMarker(attemptComment(attempt)), { kind: "attempt", attempt });
});

test("a marker reads back with Windows line ends and with text added below", () => {
  const bodies = [issuePosts(make([task("T1")]), LOAD).tasks[0].body, needsYouComment({ reason: "Costs money", ask: "Pick one" }), attemptComment(2)];
  for (const body of bodies) {
    const expected = readMarker(body);
    assert.ok(expected);
    assert.deepEqual(readMarker(body.replaceAll("\n", "\r\n")), expected);
    assert.deepEqual(readMarker(`${body}\n\nThanks, from me`), expected);
    assert.deepEqual(readMarker(`${body.replaceAll("\n", "\r\n")}\r\n\r\nmore`), expected);
  }
});

const raw = data => `<!-- factory ${JSON.stringify(data)} -->`;
const GOOD = { kind: "task", key: "T1", load: LOAD };

test("a marker is not read when it is missing, doubled, broken, unknown or not on a line of its own", () => {
  const cases = {
    "none": "just text",
    "empty": "",
    "two": `${raw(GOOD)}\n${raw(GOOD)}`,
    "two different": `${raw(GOOD)}\n${raw({ kind: "attempt", attempt: 2 })}`,
    "broken json": `<!-- factory {"kind":"task","key": -->`,
    "not an object": "<!-- factory [1] -->",
    "unknown kind": raw({ kind: "other", key: "T1", load: LOAD }),
    "no kind": raw({ key: "T1", load: LOAD }),
    "long key": raw({ ...GOOD, key: "T1234" }),
    "very long key": raw({ ...GOOD, key: `T${"1".repeat(300)}` }),
    "key zero": raw({ ...GOOD, key: "T0" }),
    "key of the wrong letter": raw({ ...GOOD, key: "D1" }),
    "deliverable with a task key": raw({ kind: "deliverable", key: "T1", load: LOAD }),
    "short load": raw({ ...GOOD, load: "abc" }),
    "capital load": raw({ ...GOOD, load: "ABCDEF0123456789" }),
    "long load": raw({ ...GOOD, load: "a".repeat(65) }),
    "load not text": raw({ ...GOOD, load: 12345678 }),
    "missing load": raw({ kind: "task", key: "T1" }),
    "attempt 1": raw({ kind: "attempt", attempt: 1 }),
    "attempt 0": raw({ kind: "attempt", attempt: 0 }),
    "attempt text": raw({ kind: "attempt", attempt: "2" }),
    "attempt fraction": raw({ kind: "attempt", attempt: 2.5 }),
    "unknown reason": raw({ kind: "needs_you", reason: "Because" }),
    "quoted": `> ${raw(GOOD)}`,
    "indented": ` ${raw(GOOD)}`,
    "before text": `${raw(GOOD)} text`,
    "after text": `text ${raw(GOOD)}`,
    "kind constructor": raw({ kind: "constructor" }),
    "kind proto": '<!-- factory {"kind":"__proto__"} -->',
    "kind toString": raw({ kind: "toString" }),
    "kind hasOwnProperty": raw({ kind: "hasOwnProperty" })
  };
  for (const [name, body] of Object.entries(cases)) assert.equal(readMarker(body), null, name);
  assert.deepEqual(readMarker(raw(GOOD)), GOOD);
});

test("needsYouComment writes the first line, the ask, and the way to answer", () => {
  assert.equal(needsYouComment({ reason: "Costs money", ask: "Pick a plan" }),
    `**Factory** · Needs you: Costs money\n\nPick a plan\n\nAnswer in a new comment. The task then starts again with your answer.\n\n<!-- factory {"kind":"needs_you","reason":"Costs money"} -->`);
  for (const reason of REASONS) assert.ok(needsYouComment(reasonOf(reason)).startsWith(`**Factory** · Needs you: ${reason}\n\n`), reason);
  assert.equal(needsYouComment({ reason: "Agents are stuck" }),
    `**Factory** · Needs you: Agents are stuck\n\nThe agents could not finish this task. Look at the latest work and say how to go on.\n\nAnswer in a new comment. The task then starts again with your answer.\n\n<!-- factory {"kind":"needs_you","reason":"Agents are stuck"} -->`);
  assert.equal(needsYouComment({ reason: "Ready for you to merge" }),
    `**Factory** · Needs you: Ready for you to merge\n\nThe work passed every check and review. Merge its pull request.\n\n<!-- factory {"kind":"needs_you","reason":"Ready for you to merge"} -->`);
});

test("the two reasons from the program refuse an ask, and the others need one", () => {
  for (const reason of ["Agents are stuck", "Ready for you to merge"]) {
    for (const ask of ["Something", "", " ", null]) assert.throws(() => needsYouComment({ reason, ask }), TypeError, `${reason} ${ask}`);
    assert.ok(needsYouComment({ reason }));
    assert.ok(needsYouComment({ reason, ask: undefined }));
  }
  for (const reason of AGENT_REASONS) {
    for (const ask of [undefined, null, "", "  \n ", 12, ["x"]]) assert.throws(() => needsYouComment({ reason, ask }), TypeError, `${reason} ${ask}`);
    assert.ok(needsYouComment({ reason, ask: "Please decide" }));
  }
  for (const reason of ["Because", "", undefined, "costs money", "constructor"]) assert.throws(() => needsYouComment({ reason, ask: "x" }), TypeError, String(reason));
});

test("attemptComment writes the line and refuses a first attempt or a number that is not whole", () => {
  assert.equal(attemptComment(2), `**Factory** · Attempt 2 has started\n\n<!-- factory {"kind":"attempt","attempt":2} -->`);
  for (const attempt of [1, 0, -1, 1.5, "2", NaN, Infinity, 2 ** 53, null, undefined]) assert.throws(() => attemptComment(attempt), TypeError, String(attempt));
});

// A comment as GitHub gives it: `mine` is true when the signed-in person wrote it.
const c = (body, mine = true) => ({ body, viewerDidAuthor: mine });
const ASK = needsYouComment({ reason: "Costs money", ask: "Pick a plan" });
const OLD_ASK = needsYouComment({ reason: "Cannot be undone", ask: "Is it safe?" });
const MARKERED = marker("T1", LOAD);
const LOOKALIKES = {
  "plain": "Factory · Needs you: Costs money",
  "bold": "**Factory** · Needs you: Costs money",
  "quoted": "> **Factory** · Needs you: Costs money",
  "quoted with text under it": "> **Factory** · Needs you: Costs money\n> Pick a plan\n\nI will take the first plan",
  "quoted below an answer": "I will take the first plan\n\n> **Factory** · Needs you: Costs money",
  "underscored": "__Factory__ · Needs you",
  "alone": "**Factory**"
};
const kindsOf = comments => readComments(comments).newComments;

test("an empty list gives nothing", () => {
  assert.deepEqual(readComments([]), { newComments: [], reason: null, lastAttempt: 0 });
});

test("after a needs_you comment, a comment of mine without a marker or Factory line is from the owner", () => {
  assert.deepEqual(readComments([c(ASK), c("Use the second plan")]), { newComments: ["owner"], reason: "Costs money", lastAttempt: 0 });
  assert.deepEqual(kindsOf([c(ASK), c("one"), c("two")]), ["owner", "owner"]);
});

test("after a needs_you comment, a comment of mine with a marker is from the factory", () => {
  assert.deepEqual(kindsOf([c(ASK), c(attemptComment(2)), c("answer"), c(MARKERED)]), ["factory", "owner", "factory"]);
});

test("a Factory line without a marker is unsure, whatever it looks like", () => {
  for (const [name, body] of Object.entries(LOOKALIKES)) assert.deepEqual(kindsOf([c(ASK), c(body)]), ["unsure"], name);
});

test("a marker inside a quote is unsure", () => {
  for (const body of [`> ${MARKERED}`, `> ${ASK.split("\n").join("\n> ")}`, `I said:\n\n> ${MARKERED}`, ` ${MARKERED}`]) {
    assert.deepEqual(kindsOf([c(ASK), c(body)]), ["unsure"], body);
  }
});

test("a comment of mine that only begins with the word, or mentions the factory, is from the owner", () => {
  for (const body of ["Factory reset is fine", "Factory resets are fine, go on", "factory", "Please ask the factory again", "The Factory team agrees · maybe", "x Factory · y"]) {
    assert.deepEqual(kindsOf([c(ASK), c(body)]), ["owner"], body);
  }
});

test("a comment from someone else is left out, even with a perfect needs_you marker", () => {
  assert.deepEqual(readComments([c(ASK, false)]), { newComments: [], reason: null, lastAttempt: 0 });
  assert.deepEqual(readComments([c(ASK), c(OLD_ASK, false), c("mine"), c("theirs", false)]), { newComments: ["owner"], reason: "Costs money", lastAttempt: 0 });
  assert.deepEqual(readComments([c(OLD_ASK), c(ASK, false), c("reply")]), { newComments: ["owner"], reason: "Cannot be undone", lastAttempt: 0 });
  for (const mine of [undefined, null, "true", 1, "yes"]) assert.deepEqual(readComments([{ body: ASK, viewerDidAuthor: mine }, c("x")]), { newComments: ["unsure"], reason: null, lastAttempt: 0 }, String(mine));
});

test("with no needs_you comment of mine, every comment of mine is unsure", () => {
  const comments = [c("hello"), c(MARKERED), c(attemptComment(2)), c("Factory reset"), c(LOOKALIKES.bold), c(ASK, false)];
  assert.deepEqual(readComments(comments), { newComments: ["unsure", "unsure", "unsure", "unsure", "unsure"], reason: null, lastAttempt: 2 });
});

test("only comments after the newest needs_you comment count, and its reason is the one given", () => {
  const result = readComments([c("early"), c(OLD_ASK), c("answer one"), c(ASK), c("answer two"), c(attemptComment(3)), c("answer three")]);
  assert.deepEqual(result, { newComments: ["owner", "factory", "owner"], reason: "Costs money", lastAttempt: 3 });
  assert.deepEqual(readComments([c(OLD_ASK), c(ASK)]), { newComments: [], reason: "Costs money", lastAttempt: 0 });
});

test("a needs_you comment of a task that was asked again counts from its newest one", () => {
  const afterFirst = [c(OLD_ASK), c("not yet clear")];
  assert.deepEqual(kindsOf(afterFirst), ["owner"]);
  assert.deepEqual(kindsOf([...afterFirst, c(ASK)]), []);
});

test("lastAttempt is the highest attempt of mine, 0 when there is none, and strangers do not count", () => {
  assert.equal(readComments([c("a"), c(ASK)]).lastAttempt, 0);
  assert.equal(readComments([c(attemptComment(2)), c(attemptComment(5)), c(attemptComment(3))]).lastAttempt, 5);
  assert.equal(readComments([c(attemptComment(4)), c(attemptComment(9), false)]).lastAttempt, 4);
  assert.equal(readComments([c(attemptComment(9), false)]).lastAttempt, 0);
  assert.equal(readComments([c(attemptComment(6)), c(ASK), c("answer")]).lastAttempt, 6);
  assert.equal(readComments([c(attemptComment(8).replaceAll("\n", "\n> ").replace(/^/, "> "))]).lastAttempt, 0);
});

test("readComments does not change the list that it is given", () => {
  const comments = freeze([c(ASK), c("answer"), c(attemptComment(2), false)]);
  const copy = structuredClone(comments);
  readComments(comments);
  assert.deepEqual(comments, copy);
});
