import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { pageData } from "./build.mjs";
import { check, next } from "./plan.mjs";
import { readPlanning } from "./read.mjs";

const MAP = `---
project: recipe-box
---
## Destination
Reviewed plan for version 1
One household can use it every day.

## Not clear yet
- **Sharing** (after: who-first): depends on sign-in

## Left out on purpose
- **Meal planning**: a separate product
`;
const q = ({ title = "A title", kind = "discuss", status = "open", after = "", body = "" } = {}) =>
  `---\ntitle: ${title}\nkind: ${kind}   # a comment\nstatus: ${status}\nafter: [${after}]\n---\n## Question\nWhich one?\n${body}`;
const ANSWER = "## Answer\nThis one.\n\n**Why:** it is simpler.\n";
const GOOD = {
  "map.md": MAP,
  "questions/who-first.md": q({ status: "answered", body: ANSWER }),
  "questions/storage.md": q({ after: "who-first" }),
  "questions/signin.md": q({ kind: "research", after: "who-first" }),
  "questions/offline.md": q({ after: "storage" }),
  "questions/scope.md": q({ after: "offline, signin" })
};

function folder(t, files) {
  const dir = mkdtempSync(join(tmpdir(), "pathfinder-"));
  t.after(() => rmSync(dir, { recursive: true }));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}
const read = (t, changes = {}) => readPlanning(folder(t, { ...GOOD, ...changes }));
const cli = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL("cli.mjs", import.meta.url)), ...args], { encoding: "utf8" });

test("a correct folder has nothing to report", t => {
  assert.deepEqual(check(read(t)), { problems: [], warnings: [] });
});

test("everything in a question is read", t => {
  const p = read(t, {
    "research/rules.md": "# Notes\n",
    "questions/who-first.md": q({ title: "Is C # ok?", status: "answered", body: `${ANSWER}
## Earlier answers
### 2026-01-02
The other one.

**Changed because:** it was slow.

## Options considered
- **This** (chosen): fast
- **That**: slow
  and costly

## Findings
Full notes: [rules](../research/rules.md)

- **Confirmed:** It works.
  Source: [Docs](https://example.com/a)
- **unknown:** How often it changes.
  Source: No reliable source found

## Conversation
- 2026-01-10 09:05 **Claude:** Recommended this.
- 2026-01-10 09:12 **You:** Agreed.
` })
  });
  assert.deepEqual(check(p).problems, []);
  const x = p.questions.find(x => x.id === "who-first");
  assert.equal(x.title, "Is C # ok?");
  assert.equal(x.kind, "discuss");
  assert.equal(x.answer, "This one.");
  assert.equal(x.why, "it is simpler.");
  assert.equal(x.notes, "rules.md");
  assert.deepEqual(x.earlier, [{ on: "2026-01-02", answer: "The other one.", because: "it was slow." }]);
  assert.deepEqual(x.options, [{ name: "This", note: "fast", chosen: true }, { name: "That", note: "slow\nand costly", chosen: false }]);
  assert.deepEqual(x.findings, [
    { text: "It works.", sure: "confirmed", source: "Docs", url: "https://example.com/a" },
    { text: "How often it changes.", sure: "unknown", source: "No reliable source found", url: null }
  ]);
  assert.deepEqual(x.talk[1], { at: "2026-01-10 09:12", who: "You", text: "Agreed." });
  assert.deepEqual(p.map.fog, [{ title: "Sharing", note: "depends on sign-in", after: ["who-first"] }]);
  assert.deepEqual(p.map.outside, [{ title: "Meal planning", why: "a separate product" }]);
});

test("Windows line endings read the same", t => {
  const crlf = Object.fromEntries(Object.entries(GOOD).map(([k, v]) => [k, v.replace(/\n/g, "\r\n")]));
  assert.deepEqual(readPlanning(folder(t, crlf)).questions, read(t).questions);
});

const S = "questions/storage.md";
const fake = (...parts) => parts.join(""); // keeps secret scanners away from made-up secrets
const mistakes = {
  "a loop": [{ [S]: q({ after: "scope" }) }, /loop: .* -> /],
  "a question after itself": [{ [S]: q({ after: "storage" }) }, /loop: storage -> storage/],
  "a missing question": [{ [S]: q({ after: "nope" }) }, /"nope", which does not exist/],
  "a missing question on the map": [{ "map.md": MAP.replace("after: who-first", "after: nope") }, /"nope", which does not exist/],
  "an answer with no reason": [{ [S]: q({ status: "answered", body: "## Answer\nYes.\n" }) }, /no reason/],
  "left out with no reason": [{ [S]: q({ status: "left-out" }) }, /left out with no reason/],
  "answered with no answer": [{ [S]: q({ status: "answered" }) }, /has no answer/],
  "an answer on an open question": [{ [S]: q({ body: ANSWER }) }, /status is "open"/],
  "a finding with no source": [{ [S]: q({ body: "## Findings\n- **likely:** Maybe.\n" }) }, /no source/],
  "a source that is not a web address": [{ [S]: q({ body: "## Findings\n- **likely:** Maybe.\n  Source: [x](javascript:alert)\n" }) }, /not a web address/],
  "missing full notes": [{ [S]: q({ body: "## Findings\nFull notes: [x](../research/x.md)\n" }) }, /research\/x.md, which does not exist/],
  "notes outside the research folder": [{ [S]: q({ body: "## Findings\nFull notes: [x](../../secret.md)\n" }) }, /full notes line/],
  "a changed answer with no reason": [{ [S]: q({ body: "## Earlier answers\n### 2026-01-02\nOld.\n" }) }, /Changed because/],
  "an impossible date": [{ [S]: q({ body: "## Conversation\n- 2026-02-31 09:00 **You:** Hi\n" }) }, /bad date/],
  "two chosen options": [{ [S]: q({ body: "## Options considered\n- **A** (chosen): x\n- **B** (chosen): y\n" }) }, /more than one chosen/],
  "a line that cannot be read": [{ [S]: q({ body: "## Conversation\nHello\n" }) }, /cannot read this line/],
  "a misspelt section": [{ [S]: q({ body: "## Finding\n- x\n" }) }, /unknown section "Finding"/],
  "a repeated section": [{ [S]: q({ body: "## Question\nAgain?\n" }) }, /"Question" twice/],
  "an unknown kind": [{ [S]: q({ kind: "guess" }) }, /needs a kind/],
  "an unknown status": [{ [S]: q({ status: "ready" }) }, /needs a status/],
  "no settings block": [{ [S]: "## Question\nWhat?\n" }, /no settings block/],
  "a bad file name": [{ "questions/My Question.md": q() }, /lowercase words/],
  "a secret in a question": [{ [S]: q({ body: `## Conversation\n- 2026-01-10 09:00 **You:** ${fake("ghp", "_", "a1".repeat(18))}\n` }) }, /GitHub token/],
  "a secret in research": [{ "research/x.md": `${fake("pass", "word")}: hunter2hunter2\n` }, /password or key/]
};
for (const [name, [changes, expected]] of Object.entries(mistakes))
  test(`check finds ${name}`, t => {
    const { problems } = check(read(t, changes));
    assert.ok(problems.some(p => expected.test(p.message)), JSON.stringify(problems));
  });

test("a missing map is reported", t => {
  assert.match(check(readPlanning(folder(t, { [S]: q() }))).problems[0].message, /is missing/);
});

test("a found secret is never printed", t => {
  const secret = fake("ghp", "_", "a1".repeat(18));
  for (const flag of ["check", "next"]) {
    const r = cli(flag, folder(t, { ...GOOD, "research/x.md": secret }));
    assert.equal(r.status, 1);
    assert.ok(!(r.stdout + r.stderr).includes(secret));
  }
});

test("ordinary writing about passwords is not a secret", t => {
  const text = "The password: something people forget. Token: decided later. Use passkeys, https://example.com/a:b\n";
  assert.deepEqual(check(read(t, { "research/x.md": text })).problems, []);
});

test("headings inside code are not sections", t => {
  const p = read(t, { [S]: q({ body: "```\n## Not a section\n```\n" }) });
  assert.deepEqual(check(p).problems, []);
});

test("reopening an answer flags what was built on it", t => {
  const { problems, warnings } = check(read(t, {
    "questions/who-first.md": q(), [S]: q({ status: "answered", after: "who-first", body: ANSWER })
  }));
  assert.deepEqual(problems, []);
  assert.match(warnings[0].message, /"who-first" before it is not answered/);
});

test("next lists ready questions, the biggest blockers first", t => {
  const n = next(read(t));
  assert.deepEqual(n.ready.map(x => [x.id, x.for, x.unlocks]), [["storage", "you", 2], ["signin", "agent", 1]]);
  assert.equal(n.waiting, 2);
  assert.equal(n.finished, false);
});

test("a question left out on purpose no longer blocks", t => {
  const n = next(read(t, { [S]: q({ status: "left-out", body: "## Answer\n**Why:** not needed.\n" }) }));
  assert.ok(n.ready.some(x => x.id === "offline"));
});

test("the plan is finished only when nothing is unclear", t => {
  const files = { "questions/a.md": q({ status: "answered", body: ANSWER }) }, clear = MAP.replace(/## Not clear yet[\s\S]*?(?=## Left)/, "");
  assert.equal(next(readPlanning(folder(t, { ...files, "map.md": MAP }))).finished, false);
  assert.equal(next(readPlanning(folder(t, { ...files, "map.md": clear }))).finished, true);
  assert.equal(next(readPlanning(folder(t, { "map.md": clear }))).finished, false);
});

test("the command line uses its exit codes", t => {
  const dir = folder(t, GOOD);
  assert.equal(cli("check", dir).status, 0);
  assert.equal(JSON.parse(cli("next", dir, "--json").stdout).ready[0].id, "storage");
  assert.equal(cli("next", folder(t, { ...GOOD, [S]: q({ after: "nope" }) })).status, 1);
  assert.equal(cli("dance", dir).status, 2);
  assert.equal(cli("check", join(dir, "nowhere")).status, 2);
});

test("control characters in titles do not reach the terminal", t => {
  const out = cli("next", folder(t, { ...GOOD, [S]: q({ title: "Bad \u001b[31mred", after: "who-first" }) })).stdout;
  assert.ok(!out.includes("\u001b") && out.includes("red"));
});

const pageOf = dir => readFileSync(join(dir, "pathfinder.html"), "utf8");
const dataIn = page => JSON.parse(/<script type="application\/json" id="data">([\s\S]*?)<\/script>/.exec(page)[1]);

test("deleting the page and building again gives the same file", t => {
  const dir = folder(t, GOOD);
  assert.equal(cli("build", dir).status, 0);
  const first = pageOf(dir);
  rmSync(join(dir, "pathfinder.html"));
  cli("build", dir);
  assert.equal(pageOf(dir), first);
});

test("building with no changes leaves the file alone", t => {
  const dir = folder(t, GOOD);
  cli("build", dir);
  const before = statSync(join(dir, "pathfinder.html")).mtimeMs;
  assert.match(cli("build", dir).stdout, /already up to date/);
  assert.equal(statSync(join(dir, "pathfinder.html")).mtimeMs, before);
});

test("files with mistakes do not build a page", t => {
  const dir = folder(t, { ...GOOD, [S]: q({ after: "nope" }) });
  assert.equal(cli("build", dir).status, 1);
  assert.ok(!existsSync(join(dir, "pathfinder.html")));
});

test("text cannot break out of the data block", t => {
  const text = "</script><script>alert(1)</script> $& $' {{DATA}}";
  const dir = folder(t, { ...GOOD, [S]: q({ title: text, after: "who-first" }) });
  cli("build", dir);
  assert.equal(pageOf(dir).match(/<\/script>/g).length, 2);
  assert.equal(dataIn(pageOf(dir)).questions.find(x => x.id === "storage").title, text);
});

test("the page date is the latest entry", t => {
  const talk = "## Conversation\n- 2026-01-10 09:05 **You:** Hi\n- 2026-01-09 09:05 **You:** Hi\n";
  assert.equal(pageData(read(t, { [S]: q({ body: talk }) })).updatedAt, "2026-01-10 09:05");
  assert.equal(pageData(read(t)).updatedAt, null);
});

test("the documented format passes its own check", t => {
  const r = cli("format");
  assert.equal(r.status, 0);
  const [map, question] = [...r.stdout.matchAll(/```markdown\n([\s\S]*?)```/g)].map(m => m[1]);
  const dir = folder(t, { "map.md": map, "questions/who-first.md": question, "questions/signin.md": q({ after: "who-first" }), "research/import-rules.md": "Notes\n" });
  const c = cli("check", dir);
  assert.equal(c.status, 0, c.stdout);
});
