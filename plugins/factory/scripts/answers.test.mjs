import assert from "node:assert/strict";
import { test } from "node:test";
import { readAnswer } from "./answers.mjs";

const REVIEWERS = ["security_quick", "security", "code", "ui", "qa"];
const ALL = [...REVIEWERS, "gatekeeper"];
const LIMITS = [["code", 2], ["ui", 1], ["qa", 2]];
const SETTINGS = { agents: { code: {}, security: {}, ui: { maxRounds: 1 }, qa: {} }, review: { maxRounds: 2 } };

const f = (id, role, more = {}) => ({ id, role, level: "must_fix", text: "Fix it", file: "notes.md", state: "open", ...more });
const task = (findings = [], more = {}) => ({ round: 1, lastTry: false, findings, ...more });
const must = text => ({ level: "must_fix", text, file: null });
const suggest = text => ({ level: "suggestion", text, file: "notes.md" });
const re = (finding, outcome) => ({ finding, outcome });
const replies = ids => ids.map(finding => ({ finding, outcome: "fixed", note: "Done" }));
const review = (verdict, more = {}) => ({ verdict, summary: "Looked it over", findings: [], recheck: [], ...more });
const build = (result, more = {}) => ({
  result, summary: "Did it", reply: [], ...(result === "ask" && { reason: "Costs money", ask: "May I?" }), ...more
});
const gate = (verdict, more = {}) => ({
  verdict, summary: "Checked", reasons: verdict === "not_yet" ? ["Not ready"] : [], recheck: [],
  ...(verdict === "person" && { reason: "Costs money", ask: "May I?" }), ...more
});
const send = answer => ({ action: "act-1", version: "a".repeat(40), answer });
const read = (t, role, answer, settings = SETTINGS) => readAnswer(t, role, send(answer), settings);

const refused = (result, pattern) => {
  assert.deepEqual(Object.keys(result), ["problems"]);
  assert.ok(result.problems.length > 0 && result.problems.every(p => typeof p === "string"));
  assert.match(result.problems.join("\n"), pattern);
  return result.problems;
};
const accepted = result => {
  assert.deepEqual(Object.keys(result).sort(), ["answer", "findings"]);
  return result;
};
const states = result => Object.fromEntries(result.findings.map(x => [x.id, x.state]));

test("badly shaped answers are refused", () => {
  const cases = [
    ["code", { ...send(review("pass")), extra: 1 }, /sent must not have an unknown field/],
    ["code", send(review("pass", { extra: true })), /sent\.answer must not have an unknown field/],
    ["code", send(review("fail", { findings: [{ ...must("x"), extra: 1 }] })), /sent\.answer\.findings\[0\] must not have an unknown field/],
    ["code", send(review("maybe")), /sent\.answer\.verdict must be one of: pass, fail/],
    ["code", { action: "act-1", version: "a".repeat(40) }, /sent\.answer is missing/],
    ["code", { ...send(review("pass")), version: "abc" }, /sent\.version must be a full Git commit id/],
    ["code", "text", /sent must be an object/],
    ["builder", send(build("done", { extra: 1 })), /sent\.answer must not have an unknown field/],
    ["builder", send(build("ask", { reason: "Because" })), /sent\.answer\.reason must be one of/],
    ["gatekeeper", send(gate("not_yet", { reasons: [] })), /sent\.answer\.reasons must not be empty/],
    ["wizard", send(review("pass")), /does not accept an answer/],
    ["script", send({ outcome: "passed" }), /does not accept an answer/],
    ["toString", send(review("pass")), /does not accept an answer/]
  ];
  for (const [role, sent, pattern] of cases) refused(readAnswer(task(), role, sent, SETTINGS), pattern);
});

test("a builder that is done replies to every open must fix and nobody else", () => {
  const findings = [...ALL.map((role, i) => f(i + 1, role)), f(7, "code", { level: "suggestion" }),
    f(8, "qa", { state: "fixed" }), f(9, "ui", { state: "accepted" })];
  const problems = refused(read(task(findings), "builder", build("done")), /says nothing about finding 1/);
  for (const id of [1, 2, 3, 4, 5, 6]) assert.ok(problems.includes(`answer.reply says nothing about finding ${id}`), String(id));
  for (const id of [7, 8, 9]) assert.ok(!problems.some(p => p.includes(`finding ${id}`)), String(id));
  for (const ids of [[1, 2, 3, 4, 5, 6], [1, 2, 3, 4, 5, 6, 7, 8, 9]]) {
    const result = accepted(read(task(findings), "builder", build("done", { reply: replies(ids) })));
    assert.deepEqual(result.findings, findings);
  }
  const declined = replies([1, 2, 3, 4, 5, 6]).map(r => ({ ...r, outcome: "declined" }));
  assert.deepEqual(accepted(read(task(findings), "builder", build("done", { reply: declined }))).findings, findings);
  for (const result of ["ask", "too_big"]) {
    accepted(read(task(findings), "builder", build(result)));
    accepted(read(task(findings), "builder", build(result, { reply: replies([2]) })));
  }
});

test("a reply to an unknown finding or a second reply to one is refused for every result", () => {
  const findings = [f(1, "code"), f(2, "gatekeeper")];
  for (const result of ["done", "ask", "too_big"]) {
    const valid = result === "done" ? replies([1, 2]) : [];
    const unknown = read(task(findings), "builder", build(result, { reply: [...valid, ...replies([99])] }));
    refused(unknown, new RegExp(`answer\\.reply\\[${valid.length}\\]\\.finding is not a finding this agent can answer`));
    const twice = read(task(findings), "builder", build(result, { reply: [...replies([1, 2]), ...replies([1])] }));
    refused(twice, /answer\.reply\[2\]\.finding is listed more than once/);
  }
});

test("a reviewer and the gatekeeper must re-check their own open must fix, and a re-check sets the state", () => {
  for (const role of ALL) {
    const other = role === "qa" ? "code" : "qa";
    const findings = [f(1, role), f(2, role, { level: "suggestion" }), f(3, role, { state: "fixed" }), f(4, other)];
    const none = role === "gatekeeper" ? gate("not_yet") : review("fail");
    const problems = refused(read(task(findings), role, none), /says nothing about finding 1/);
    assert.equal(problems.length, 1, role);
    const verdict = recheck => recheck.some(r => r.outcome === "open") ? "fail" : "pass";
    const check = recheck => role === "gatekeeper" ? gate("not_yet", { recheck }) : review(verdict(recheck), { recheck });
    assert.deepEqual(states(accepted(read(task(findings), role, check([re(1, "fixed")])))), { 1: "fixed", 2: "open", 3: "fixed", 4: "open" }, role);
    for (const outcome of ["fixed", "open", "accepted"]) {
      const result = accepted(read(task(findings), role, check([re(1, "fixed"), re(2, outcome), re(3, outcome)])));
      assert.deepEqual(states(result), { 1: "fixed", 2: outcome, 3: outcome, 4: "open" }, `${role} ${outcome}`);
    }
  }
});

test("only the role that raised a finding may re-check it, except security for the quick pass", () => {
  for (const checker of ALL) for (const raised of ALL) {
    const t = task([f(1, raised, { state: "fixed" })]);
    const answer = checker === "gatekeeper" ? gate("not_yet", { recheck: [re(1, "accepted")] }) : review("pass", { recheck: [re(1, "accepted")] });
    const result = read(t, checker, answer);
    if (checker === raised || (checker === "security" && raised === "security_quick")) assert.equal(states(accepted(result))[1], "accepted");
    else refused(result, /answer\.recheck\[0\]\.finding is not a finding this agent can answer/);
  }
});

test("security need not re-check the quick pass, and counts one it re-checks as open as its own", () => {
  const t = task([f(1, "security_quick")]);
  assert.deepEqual(states(accepted(read(t, "security", review("pass")))), { 1: "open" });
  refused(read(t, "security", review("fail")), /answer\.verdict cannot be "fail" without an open "must fix"/);
  refused(read(t, "security", review("pass", { recheck: [re(1, "open")] })), /answer\.verdict cannot be "pass" with an open "must fix"/);
  assert.deepEqual(states(accepted(read(t, "security", review("fail", { recheck: [re(1, "open")] })))), { 1: "open" });
  assert.deepEqual(states(accepted(read(t, "security", review("pass", { recheck: [re(1, "fixed")] })))), { 1: "fixed" });
});

test("a reviewer passes or fails by its own open must fix, never by another role's", () => {
  for (const role of REVIEWERS) {
    const others = [f(1, role === "qa" ? "code" : "qa"), f(2, "gatekeeper")];
    const pass = /answer\.verdict cannot be "pass" with an open "must fix"/;
    const fail = /answer\.verdict cannot be "fail" without an open "must fix"/;
    refused(read(task(others), role, review("pass", { findings: [must("Broken")] })), pass);
    refused(read(task(), role, review("fail")), fail);
    refused(read(task(others), role, review("fail", { findings: [suggest("Tidy")] })), fail);
    refused(read(task(others), role, review("fail")), fail);
    accepted(read(task(others), role, review("pass")));
    accepted(read(task(others), role, review("pass", { findings: [suggest("Tidy")] })));
    accepted(read(task(others), role, review("fail", { findings: [must("Broken")] })));
    const own = task([f(1, role)]);
    refused(read(own, role, review("pass", { recheck: [re(1, "open")] })), pass);
    accepted(read(own, role, review("fail", { recheck: [re(1, "open")] })));
    accepted(read(own, role, review("pass", { recheck: [re(1, "fixed")] })));
  }
});

test("the gatekeeper is not safe while any must fix is open, and its reasons are not findings", () => {
  const findings = [f(1, "gatekeeper"), f(2, "security")];
  const safe = /answer\.verdict cannot be "safe" while a "must fix" is open/;
  refused(read(task(findings), "gatekeeper", gate("safe", { recheck: [re(1, "fixed")] })), safe);
  refused(read(task([f(1, "gatekeeper")]), "gatekeeper", gate("safe", { recheck: [re(1, "open")] })), safe);
  refused(read(task([f(1, "gatekeeper"), f(2, "qa", { level: "suggestion" }), f(3, "code")]), "gatekeeper", gate("safe", { recheck: [re(1, "fixed")] })), safe);
  const closed = task([f(1, "gatekeeper"), f(2, "security", { state: "fixed" }), f(3, "qa", { level: "suggestion" })]);
  assert.equal(states(accepted(read(closed, "gatekeeper", gate("safe", { recheck: [re(1, "fixed")] }))))[1], "fixed");
  for (const answer of [gate("not_yet", { recheck: [re(1, "open")], reasons: ["One", "Two"] }), gate("person", { recheck: [re(1, "open")] })]) {
    const result = accepted(read(task(findings), "gatekeeper", answer));
    assert.deepEqual(result.findings, [{ ...findings[0] }, findings[1]]);
    assert.deepEqual(result.answer, answer);
  }
});

test("new findings follow the highest id, take the reviewer's role and start open", () => {
  const added = [must("Broken"), suggest("Tidy"), { level: "must_fix", text: "Other", file: "a.js" }];
  const old = [f(7, "qa", { state: "fixed" }), f(3, "gatekeeper", { state: "accepted" })];
  const result = accepted(read(task(old), "ui", review("fail", { findings: added })));
  assert.deepEqual(result.findings, [...old, ...added.map((x, i) => ({ id: 8 + i, role: "ui", ...x, state: "open" }))]);
  const first = accepted(read(task(), "security_quick", review("fail", { findings: added.slice(0, 2) })));
  assert.deepEqual(first.findings.map(x => [x.id, x.role, x.state]), [[1, "security_quick", "open"], [2, "security_quick", "open"]]);
});

test("past the round limit, code, ui and qa turn new must fix into suggestions", () => {
  for (const [role, max] of LIMITS) for (const round of [max, max + 1, max + 3]) for (const lastTry of [false, true]) {
    const t = task([], { round, lastTry }), past = round > max && !lastTry, label = `${role} ${round} ${lastTry}`;
    const mixed = [must("Broken"), suggest("Tidy")];
    if (past) {
      const result = accepted(read(t, role, review("fail", { findings: mixed })));
      assert.equal(result.answer.verdict, "pass", label);
      assert.deepEqual(result.answer.findings.map(x => x.level), ["suggestion", "suggestion"], label);
      assert.deepEqual(result.findings.map(x => [x.id, x.level, x.state]), [[1, "suggestion", "open"], [2, "suggestion", "open"]], label);
      accepted(read(t, role, review("pass", { findings: mixed })));
    } else {
      const result = accepted(read(t, role, review("fail", { findings: mixed })));
      assert.deepEqual([result.answer.verdict, result.findings[0].level], ["fail", "must_fix"], label);
      refused(read(t, role, review("pass", { findings: mixed })), /cannot be "pass"/);
    }
    refused(read(t, role, review("fail", { findings: [suggest("Tidy")] })), /cannot be "fail" without/);
    refused(read(t, role, review("fail")), /cannot be "fail" without/);
    const own = task([f(1, role)], { round, lastTry });
    refused(read(own, role, review("fail", { findings: mixed })), /says nothing about finding 1/);
    const stays = read(own, role, review("fail", { findings: mixed, recheck: [re(1, "open")] }));
    assert.equal(accepted(stays).answer.verdict, "fail", label);
    assert.equal(stays.findings[1].level, past ? "suggestion" : "must_fix", label);
    refused(read(own, role, review("pass", { findings: mixed, recheck: [re(1, "open")] })), /cannot be "pass"/);
    const closed = read(own, role, review("fail", { findings: mixed, recheck: [re(1, "fixed")] }));
    assert.equal(accepted(closed).answer.verdict, past ? "pass" : "fail", label);
    const tidy = task([f(1, role, { level: "suggestion" })], { round, lastTry });
    const again = read(tidy, role, review("fail", { findings: mixed, recheck: [re(1, "open")] }));
    assert.equal(accepted(again).answer.verdict, past ? "pass" : "fail", label);
  }
});

test("the round limit never applies to security or the quick pass", () => {
  for (const role of ["security", "security_quick"]) {
    const t = task([], { round: 9 });
    const result = accepted(read(t, role, review("fail", { findings: [must("Broken")] })));
    assert.deepEqual([result.answer.verdict, result.findings[0].level], ["fail", "must_fix"], role);
    refused(read(t, role, review("pass", { findings: [must("Broken")] })), /cannot be "pass"/);
  }
});

test("problems never repeat sent text or numbers", () => {
  const mail = "jo@example.com", id = 5550100;
  const t = task([f(1, "code")]);
  const cases = [
    ["code", { ...send(review("pass")), [mail]: mail }, /sent must not have an unknown field/],
    ["code", { action: mail, version: mail, answer: review(mail, { summary: mail }) }, /sent\.version must be a full Git commit id/],
    ["code", send(review("fail", { findings: [{ level: mail, text: id, file: id }] })), /findings\[0\]\.level must be one of/],
    ["code", send(review("fail", { findings: [{ level: "must_fix", text: mail, file: id + 0.5 }] })), /findings\[0\]\.file must be text/],
    ["code", send(review("pass", { recheck: [re(id, "fixed"), re(id, mail), re(id + 0.5, "fixed")] })), /recheck\[1\]\.outcome must be one of/],
    ["code", send(review("pass", { summary: mail, recheck: [re(1, "fixed"), re(id, "fixed")] })), /recheck\[1\]\.finding is not a finding/],
    ["builder", send(build("done", { reply: [...replies([1, id]), ...replies([id])], summary: mail })), /reply\[1\]\.finding is not a finding/],
    ["builder", send(build("ask", { reply: replies([1, 1, id]), ask: mail })), /reply\[1\]\.finding is listed more than once/],
    ["builder", send(build("ask", { reply: [{ finding: id, outcome: mail, note: mail }], ask: mail })), /reply\[0\]\.outcome must be one of/],
    ["builder", send(build("ask", { reason: mail, ask: id })), /answer\.reason must be one of/],
    ["gatekeeper", send(gate("not_yet", { reasons: [mail, id], recheck: [re(id, "fixed")] })), /reasons\[1\] must be text/],
    ["gatekeeper", send(gate("person", { ask: mail, recheck: [re(id, "fixed")] })), /recheck\[0\]\.finding is not a finding/],
    ["gatekeeper", send(gate("person", { reason: mail, ask: mail })), /answer\.reason must be one of/],
    [mail, send(review("pass", { summary: mail })), /does not accept an answer/]
  ];
  for (const [role, sent, pattern] of cases) {
    const problems = refused(readAnswer(t, role, sent, SETTINGS), pattern);
    const text = JSON.stringify(problems);
    for (const secret of ["example", "jo@", "5550100"]) assert.ok(!text.includes(secret), `${role} ${secret}`);
  }
});

const deepFreeze = value => {
  if (value !== null && typeof value === "object") Object.values(value).forEach(deepFreeze);
  return Object.freeze(value);
};

test("reading an answer never changes its inputs", () => {
  const findings = [f(1, "code"), f(2, "gatekeeper"), f(3, "security_quick"), f(4, "ui", { state: "fixed" })];
  const calls = [
    ["code", review("fail", { findings: [must("Broken")], recheck: [re(1, "open"), re(4, "open")] })],
    ["code", review("pass", { recheck: [re(1, "fixed")], findings: [suggest("Tidy")] })],
    ["ui", review("fail", { findings: [must("Broken")] })],
    ["security", review("pass", { recheck: [re(3, "accepted")] })],
    ["gatekeeper", gate("not_yet", { recheck: [re(2, "fixed")] })],
    ["builder", build("done", { reply: replies([1, 2, 3]) })],
    ["builder", build("done")],
    ["code", review("pass", { recheck: [re(99, "fixed")] })]
  ];
  for (const round of [1, 5]) for (const [role, answer] of calls) {
    const inputs = [task(findings, { round }), send(answer), SETTINGS];
    const before = structuredClone(inputs);
    deepFreeze(inputs);
    readAnswer(inputs[0], role, inputs[1], inputs[2]);
    assert.deepEqual(inputs, before, `${role} ${round}`);
  }
});
