import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseReviewers } from "./reviewers.mjs";

const ROLES = ["security_quick", "security", "code", "ui", "qa"];
const TYPES = ["feature", "bug", "chore", "docs", "test", "research"];
const RUNS = ["auto", "always", "never"];

const settings = (run = {}, always = {}) => ({
  agents: Object.fromEntries(["code", "security", "ui", "qa"].map(r => [r, { run: run[r] ?? "auto" }])),
  review: { alwaysReview: { security: [], ui: [], ...always } }
});
const task = (more = {}) => ({
  type: "feature", areas: [], risk: "low", round: 1, lastTry: false, files: ["notes.md"], findings: [], ...more
});
const finding = (role, more = {}) => ({ id: 1, role, level: "must_fix", text: "Fix it", file: "notes.md", state: "open", ...more });
const pick = (t, s = settings(), o) => chooseReviewers(t, s, o);

test("round one picks reviewers by task type", () => {
  const expected = {
    feature: ["security_quick", "code", "qa"], bug: ["security_quick", "code", "qa"], chore: ["security_quick", "code"],
    docs: ["security_quick"], test: ["security_quick", "code"], research: ["security_quick", "code"]
  };
  for (const type of TYPES) assert.deepEqual(pick(task({ type })), expected[type], type);
});

test("later rounds keep only the quick pass and code", () => {
  const expected = { feature: ["security_quick", "code"], bug: ["security_quick", "code"], docs: ["security_quick"] };
  for (const type of TYPES) assert.deepEqual(pick(task({ type, round: 2 })), expected[type] ?? ["security_quick", "code"], type);
  assert.deepEqual(pick(task({ round: 3, areas: ["ui"] })), ["security_quick", "code"]);
});

test("the last try picks like round one in any round", () => {
  for (const round of [1, 2, 3]) for (const type of TYPES)
    assert.deepEqual(pick(task({ type, round, lastTry: true })), pick(task({ type })), `${type} ${round}`);
});

test("the quick pass is always there", () => {
  for (const type of TYPES) for (const risk of ["low", "medium", "high"]) for (const round of [1, 2, 3])
    for (const lastTry of [false, true]) for (const run of RUNS) {
      const s = settings({ code: run, security: run, ui: run, qa: run });
      assert.equal(pick(task({ type, risk, round, lastTry }), s)[0], "security_quick", `${type} ${risk} ${round} ${lastTry} ${run}`);
    }
});

test("high risk brings full security in every round", () => {
  for (const round of [1, 2]) assert.deepEqual(pick(task({ risk: "high", type: "docs", round })), ["security_quick", "security"]);
});

test("the ui area or a ui file brings ui in round one only", () => {
  assert.ok(pick(task({ areas: ["ui"] })).includes("ui"));
  assert.ok(!pick(task(), settings({}, { ui: ["**/*.css"] })).includes("ui"));
  assert.ok(pick(task({ files: ["a/b/site.CSS"] }), settings({}, { ui: ["**/*.css"] })).includes("ui"));
  assert.ok(!pick(task({ areas: ["ui"], round: 2 })).includes("ui"));
});

test("sensitive files bring full security, and later rounds look at the fix files", () => {
  const s = settings({}, { security: ["src/auth/**"] });
  assert.ok(pick(task({ files: ["src/auth/.env"] }), s).includes("security"));
  assert.ok(pick(task({ files: ["src/auth/a/b.js"] }), s).includes("security"));
  assert.ok(!pick(task({ files: ["src/authentic/a.js"] }), s).includes("security"));
  assert.ok(!pick(task({ files: ["lib/src/auth/a.js"] }), s).includes("security"));
  const later = task({ files: ["src/auth/a.js", "b.js"], round: 2 });
  assert.ok(!pick(later, s, { fixFiles: ["b.js"] }).includes("security"));
  assert.ok(pick(later, s, { fixFiles: ["src/auth/x.js"] }).includes("security"));
  assert.ok(pick(later, s).includes("security"));
});

test("file patterns treat only star, double star and question mark as wildcards", () => {
  const match = (glob, file) => pick(task({ type: "docs", files: [file] }), settings({}, { security: [glob] })).includes("security");
  assert.ok(match("**/x.js", "x.js"));
  assert.ok(match("**/x.js", "a/b/x.js"));
  assert.ok(match("src/*.js", "src/a.js"));
  assert.ok(!match("src/*.js", "src/a/b.js"));
  assert.ok(match("a?c.js", "abc.js"));
  assert.ok(!match("a?c.js", "a/c.js"));
  assert.ok(match("a.js", "A.JS"));
  assert.ok(match("src/**", "src/a\nb/c.js"));
  assert.ok(!match("a.js", "abjs"));
  for (const literal of ["[a].js", "(a).js", "a+.js", "{a}.js", "$a.js", "a|b.js"]) {
    assert.ok(match(literal, literal), literal);
    assert.ok(!match(literal, "a.js"), literal);
  }
  assert.ok(!match("[ab].js", "a.js"));
  assert.ok(!match("a+.js", "aa.js"));
});

test("always runs a reviewer in round one and the last try, never leaves it out", () => {
  const s = settings({ ui: "always", security: "always", qa: "always" });
  assert.deepEqual(pick(task({ type: "docs" }), s), ROLES.filter(r => r !== "code"));
  assert.deepEqual(pick(task({ type: "docs", lastTry: true, round: 3 }), s), ROLES.filter(r => r !== "code"));
  assert.deepEqual(pick(task({ round: 2 }), s), ["security_quick", "code"]);
});

test("never leaves a reviewer out but not the quick pass", () => {
  const s = settings({ code: "never", security: "never", ui: "never", qa: "never" });
  assert.deepEqual(pick(task({ risk: "high", areas: ["ui"] }), s), ["security_quick"]);
  assert.deepEqual(pick(task({ round: 2 }), s), ["security_quick"]);
});

test("a reviewer with an open must fix comes back in every round, even when turned off", () => {
  const s = settings({ ui: "never", qa: "never" });
  for (const round of [1, 2, 3]) {
    const t = task({ round, findings: [finding("ui"), finding("qa")] });
    assert.deepEqual(pick(t, s), ["security_quick", "code", "ui", "qa"], `round ${round}`);
  }
  assert.deepEqual(pick(task({ type: "docs", round: 2, findings: [finding("security")] })), ["security_quick", "security"]);
});

test("suggestions, closed findings and gatekeeper findings bring nobody back", () => {
  const findings = [finding("ui", { level: "suggestion" }), finding("qa", { state: "fixed" }),
    finding("security", { state: "accepted" }), finding("gatekeeper")];
  assert.deepEqual(pick(task({ type: "docs", round: 2, findings })), ["security_quick"]);
});

test("a quick pass finding brings full security in round one and the last try only", () => {
  assert.ok(pick(task(), settings(), { quickFound: true }).includes("security"));
  assert.ok(pick(task({ round: 2, lastTry: true }), settings(), { quickFound: true }).includes("security"));
  assert.ok(!pick(task({ round: 2 }), settings(), { quickFound: true }).includes("security"));
});

test("full security turned off stays off even after a quick pass finding", () => {
  const s = settings({ security: "never" });
  assert.deepEqual(pick(task({ type: "docs", risk: "high" }), s, { quickFound: true }), ["security_quick"]);
});

test("choosing reviewers leaves its input alone and returns roles in a fixed order", () => {
  const t = task({ risk: "high", areas: ["ui"], findings: [finding("qa")] });
  const s = settings({ ui: "always" }, { ui: ["*.css"] });
  const before = structuredClone([t, s]);
  const out = pick(structuredClone(t), s);
  assert.deepEqual(out, ROLES);
  pick(Object.freeze(t), s, { fixFiles: Object.freeze(["a"]), quickFound: true });
  assert.deepEqual([t, s], before);
});
