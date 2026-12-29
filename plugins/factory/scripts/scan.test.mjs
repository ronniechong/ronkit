import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { scan } from "./scan.mjs";

// Samples are put together while the test runs, so no line here looks like a real key or person.
const fake = (...parts) => parts.join("");
const NONE = { email: "", blocked: [], allowed: [], computerName: "" };
const ME = { email: fake("sam", "@", "acme-made-up.com"), blocked: ["Quibblewick"], allowed: [], computerName: fake("Sams-Lap", "top.local") };
const run = (text, personal = {}) => scan(text, { ...NONE, ...personal });
const around = sample => `first line\nWe noticed ${sample} in the middle today.\nlast line`;
const freeze = value => {
  if (value && typeof value === "object") Object.values(value).forEach(freeze);
  return Object.freeze(value);
};

const KEY = "a private key", TOKEN = "a GitHub token", PASSWORD = "a password or key", EMAIL = "an email address", PHONE = "a phone number";
const HOME = "a home folder", ADDRESS = "a private network address", BLOCKED = "a blocked word", COMPUTER = "this computer's name";
const SAMPLES = [
  [KEY, fake("-----BEGIN RSA ", "PRIVATE KEY-----")],
  ["an AWS key", fake("AK", "IA", "ABCDEFGH12345678")],
  [TOKEN, fake("gh", "p_", "a1".repeat(18))],
  [TOKEN, fake("github", "_pat_", "B2".repeat(20))],
  ["a GitLab token", fake("gl", "pat-", "abcDEF1234".repeat(2))],
  ["an npm token", fake("np", "m_", "Z9".repeat(18))],
  ["an API key", fake("s", "k-", "proj1234".repeat(3))],
  ["a Google key", fake("AI", "za", "Qx7_".repeat(9))],
  ["a Slack token", fake("xo", "xb-", "1234567890", "-abcdefghij")],
  ["a sign-in token", fake("ey", "Jh", "bGciOiJIUzI1NiJ9.ey", "JzdWIiOiJ4eHgifQ.sig")],
  ["a sign-in token", fake("Bear", "er ", "abcd1234efgh5678ijkl")],
  ["a password in a web address", fake("https://admin", ":pw9xyz", "@acme-made-up.com/app")],
  [PASSWORD, fake("pass", "word: ", "hunter", "2abc")],
  [PASSWORD, fake("SOME_", "KEY=", "abc123def456")],
  [PASSWORD, fake('"client_', 'secret": "', "abc123def456ghi", '"')],
  ["your email", ME.email],
  [EMAIL, fake("jo.lee", "@", "acme-made-up.com")],
  [PHONE, fake("04", "12 345 678")],
  [PHONE, fake("(0", "2) 98", "76 5432")],
  [PHONE, fake("+61 4", "12 345 678")],
  [PHONE, fake("+44 20 ", "7946 0958")],
  [HOME, fake("/Us", "ers/", "joanne")],
  [HOME, fake("C:", "\\Users", "\\", "joanne", "\\code")],
  [HOME, fake("-Us", "ers-", "joanne", "-code")],
  [ADDRESS, fake("10.", "20.30.40")],
  [ADDRESS, fake("192.", "168.1.20")],
  [ADDRESS, fake("fd", "12:3456::", "1")],
  [COMPUTER, "Sams-Laptop"],
  [BLOCKED, "Quibblewick"],
  [KEY, fake("-----BEGIN ", "PRIVATE KEY-----")]
];
const MORE = [
  ["an API key", fake("s", "k_li", "ve_", "Ab12".repeat(5))],
  [EMAIL, fake("jo.lee", "%40", "acme-made-up.com")],
  [PHONE, fake("1300 ", "123 456")],
  [PHONE, fake("(415) ", "555-0132")],
  [HOME, fake("/ho", "me/", "samuel", "/code")],
  [ADDRESS, fake("172.", "20.5.9")],
  [ADDRESS, fake("http://", "nas", ".local/share")],
  ["an AWS key", fake("AS", "IA", "ABCDEFGH12345678")],
  ...["o", "u", "s", "r"].map(letter => [TOKEN, fake("gh", letter, "_", "a1".repeat(18))]),
  ["an API key", fake("h", "f_", "Ab12".repeat(9))],
  ["an API key", fake("S", "G.", "Ab12".repeat(5), ".", "Cd34".repeat(5))],
  ["a Google key", fake("GOC", "SPX-", "Ab12".repeat(6))],
  ["a Google key", fake("ya", "29.", "Ab12".repeat(6))],
  ["a Slack token", fake("https://hooks.", "slack.com/services/", "T0AB12/B0CD34/", "Ef56".repeat(5))],
  ...["passwd", "passphrase", "pwd"].map(name => [PASSWORD, fake(name, "=", "834", "92716")]),
  ...["token", "apikey", "accessKey", "AccountKey", "privateKey"].map(name => [PASSWORD, fake(name, "=", "abc123", "def456")]),
  ["your email", ME.email.replace("@", "%40")],
  [HOME, fake("/mnt/c/Us", "ers/", "joanne")],
  [ADDRESS, fake("172.", "31.5.9")],
  [ADDRESS, fake("169.", "254.10.20")],
  [ADDRESS, fake("100.", "101.10.20")],
  [ADDRESS, fake("fe", "80::", "1")],
  [ADDRESS, fake("http://", "nas", ".lan/share")],
  [ADDRESS, fake("http://", "nas", ".home.arpa/share")]
];

const kinds = findings => findings.map(f => f.kind);
const hidden = (kind, text, findings) => {
  const json = JSON.stringify(findings);
  assert.ok(!json.includes(text), `${kind}: whole value shown`);
  for (let i = 0; i + 5 <= text.length; i++) {
    const part = text.slice(i, i + 5);
    if (!kind.toLowerCase().includes(part.toLowerCase())) assert.ok(!json.includes(part), `${kind}: shows "${part}"`);
  }
};

test("there are exactly thirty planted samples", () => assert.equal(SAMPLES.length, 30));

test("each planted sample gives one finding of its kind on line 2", () => {
  for (const [kind, sample] of [...SAMPLES, ...MORE]) {
    const found = run(around(sample), ME);
    assert.deepEqual(found.map(({ line, kind }) => ({ line, kind })), [{ line: 2, kind }], `${kind}: ${sample.length} chars`);
    hidden(kind, sample, found);
  }
});

test("emails and short blocked words show very little", () => {
  const shown = (text, personal) => run(text, personal).map(f => f.shown);
  assert.deepEqual(shown(fake("jo.lee", "@", "acme-made-up.com")), ["j…@…"]);
  assert.deepEqual(shown(fake("jo.lee", "%40", "acme-made-up.com")), ["j…@…"]);
  assert.deepEqual(shown(fake("j", "@", "acme-made-up.com")), ["…@…"]);
  assert.deepEqual(shown("a Zed here", { blocked: ["Zed"] }), ["…"]);
  assert.deepEqual(shown("a Zeds here", { blocked: ["Zeds"] }), ["Z…"]);
});

test("clean texts give no findings", () => {
  const clean = [
    "jo@example.com", "jo@sub.example.org", "jo@anything.test", "git@github.com:owner/repo.git", "icon@2x.png",
    "some-package@18.2.0", "2026-12-29", "2026-12-29T00:51:08Z", "abcdef0123456789abcdef0123456789abcdef01",
    "versions 10.2.3", "v10.0.0.1", "172.32.0.1", "8.8.8.8", "10.0.19045.1", "password: required", "token: undefined",
    "maxTokens: 200000", "secret=${{ secrets.DEPLOY_KEY_1 }}", ".env.local", "settings.local.json", "/Users/<name>/x",
    "/Users/$USER", "/home/runner/work", "src/home/index.js", "https://github.com/owner/repo/issues/12", "#1234",
    "1,234,567", "300 lines, 5 files", "jo@example.net", "/Users/user/code", "token: 12345678", "10.1.2.3.4", "100.128.0.1",
    "issue-0412345678", "0412345678abc", "+1 2345 6789 0123 4567"
  ];
  for (const text of clean) assert.deepEqual(run(around(text), ME), [], text);
});

test("allowed items pass in any case", () => {
  const email = fake("jo", "@", "acme-made-up.com"), phone = fake("0412 345 ", "678"), address = fake("10.0", ".0.1");
  const cases = [[email, email.toUpperCase()], [phone, phone], [address, address], ["Quibblewick", "QUIBBLEWICK"]];
  for (const [allowed, text] of cases) assert.deepEqual(run(`see ${text} here`, { blocked: ["quibblewick"], allowed: [allowed] }), [], text);
  assert.deepEqual(run(`see ${email} here`, { allowed: [email.toUpperCase()] }), []);
});

test("an allowed value does not allow a longer one that starts with it", () => {
  const cases = [
    [fake("10.0", ".0.1"), fake("10.0", ".0.15"), ADDRESS],
    [fake("jo@", "acme-made-up.com"), fake("jo@", "acme-made-up.com.au"), EMAIL],
    [fake("0412 345 ", "678"), fake("0412 345 ", "6789"), PHONE]
  ];
  for (const [allowed, text, kind] of cases) assert.deepEqual(kinds(run(`see ${text} here`, { allowed: [allowed] })), [kind], text);
});

test("an allowed phrase lets a blocked word through only inside the phrase", () => {
  const personal = { blocked: ["Acme"], allowed: ["Acme Corp"] };
  assert.deepEqual(run("Acme Corp and ACME CORP", personal), []);
  assert.deepEqual(run("Acme Corp\nthen Acme", personal).map(f => f.line), [2]);
});

test("blocked words match whole words in any case", () => {
  const blocked = ["Acme"];
  for (const text of ["ACME", "acme.", "(acme)", "acme_client", "acme-web", "Acme's"]) assert.deepEqual(kinds(run(text, { blocked })), [BLOCKED], text);
  for (const text of ["acmeish", "macme", "acme2"]) assert.deepEqual(run(text, { blocked }), [], text);
});

test("a name of two words is found with other separators and over two lines", () => {
  for (const text of ["jo-smith", "JO_SMITH", "Jo Smith"]) assert.deepEqual(kinds(run(text, { blocked: ["Jo Smith"] })), [BLOCKED], text);
  assert.deepEqual(run("x\njo\nsmith", { blocked: ["Jo Smith"] }).map(f => f.line), [2]);
});

test("accents, special characters and invisible characters do not hide a word", () => {
  const composed = "Jos\u00e9", decomposed = "Jose\u0301";
  for (const [word, text] of [[composed, decomposed], [decomposed, composed], ["a+b (c)", "see a+b (c) here"], ["Acme", "Ac\u200Bme"], ["Acme", "Ac\u00ADme"], ["Acme", "Ac\uFEFFme"], ["--", "a -- b"]]) {
    assert.deepEqual(kinds(run(text, { blocked: [word] })), [BLOCKED], text);
  }
  const key = fake("gh", "p_", "a1".repeat(9), "\u200B", "a1".repeat(9));
  assert.deepEqual(kinds(run(key)), [TOKEN]);
});

test("the same word twice gives two findings", () => {
  assert.equal(run("acme and acme", { blocked: ["acme"] }).length, 2);
});

test("the computer's name is found in any form", () => {
  const computerName = "Jos-MacBook-Air.local";
  for (const text of ["Jos-MacBook-Air.local", "Jos-MacBook-Air", "Jo's MacBook Air", "JOS-MACBOOK-AIR", "jo\u2019s macbook air"]) {
    assert.deepEqual(kinds(run(text, { computerName })), [COMPUTER], text);
  }
  assert.deepEqual(kinds(run("jos-laptop", { computerName: "Jo\u2019s Laptop" })), [COMPUTER]);
  for (const text of ["localhost", "LocalHost"]) assert.deepEqual(run(text, { computerName: "localhost" }), [], text);
});

test("your own email is found even at example.com, and named as yours", () => {
  assert.deepEqual(kinds(run("mail jo@example.com now", { email: "jo@example.com" })), ["your email"]);
  assert.deepEqual(run("mail jo@example.com now"), []);
});

test("findings come in the order of the text and lines count \\r\\n", () => {
  const text = [fake("call 0412 ", "345 678"), fake("mail jo@", "acme-made-up.com"), fake("at 192.", "168.1.20")].join("\r\n");
  assert.deepEqual(run(text).map(({ line, kind }) => [line, kind]), [[1, PHONE], [2, EMAIL], [3, ADDRESS]]);
  assert.deepEqual(run("a\rb\racme", { blocked: ["acme"] }).map(f => f.line), [3]);
  const key = fake("gh", "p_", "a1".repeat(18));
  assert.deepEqual(run(`a\r\nb\r\n${key}`).map(f => f.line), [3]);
});

test("a value inside another finding is reported once", () => {
  assert.deepEqual(kinds(run(fake("jo@", "acme-made-up.com"), { blocked: ["acme"] })), [EMAIL]);
});

test("missing or wrong arguments throw a TypeError", () => {
  const bad = [
    ...Object.keys(NONE).map(key => ({ ...NONE, [key]: undefined })),
    { ...NONE, blocked: "a" }, { ...NONE, blocked: null }, { ...NONE, allowed: "a" }, { ...NONE, email: 5 }, { ...NONE, computerName: null }
  ];
  for (const personal of bad) assert.throws(() => scan("text", personal), TypeError);
  for (const text of [5, null, undefined, ["a"]]) assert.throws(() => scan(text, NONE), TypeError);
  assert.throws(() => scan("text"), TypeError);
});

test("the input is not changed and a second call gives the same result", () => {
  const personal = freeze({ ...ME, blocked: ["Quibblewick"], allowed: ["x"] });
  const text = around(fake("gh", "p_", "a1".repeat(18)));
  const first = scan(text, personal);
  assert.deepEqual(scan(text, personal), first);
  assert.equal(first.length, 1);
});

test("long texts of one repeated piece are scanned within 2 seconds", () => {
  for (const unit of ["a", "a.", "secret", "a@", "+1 ", "://", "fd00:"]) {
    const text = unit.repeat(Math.ceil(65000 / unit.length)).slice(0, 65000);
    const start = performance.now();
    scan(text, ME);
    assert.ok(performance.now() - start < 2000, `"${unit}" took ${Math.round(performance.now() - start)} ms`);
  }
});

test("this test file holds nothing that looks private", () => {
  assert.deepEqual(scan(readFileSync(new URL(import.meta.url), "utf8"), NONE), []);
});
