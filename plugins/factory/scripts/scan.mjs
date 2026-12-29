// Finds secrets and personal details in a text before it is posted.
// A finding gives the line, the kind and a hidden value, never the value itself.

const SECRETS = {
  "a private key": /-----BEGIN [A-Z ]*PRIVATE KEY/g,
  "an AWS key": /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  "a GitHub token": /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/g,
  "a GitLab token": /\bglpat-[\w-]{20,}/g,
  "an npm token": /\bnpm_[A-Za-z0-9]{30,}/g,
  "an API key": /\b(?:sk-[\w-]{20,}|[sr]k_live_[A-Za-z0-9]{16,}|hf_[A-Za-z0-9]{30,}|SG\.[\w-]{16,}\.[\w-]{16,})/g,
  "a Google key": /\b(?:AIza[\w-]{35}|GOCSPX-[\w-]{20,}|ya29\.[\w-]{20,})/g,
  "a Slack token": /\bxox[abeprs]-[A-Za-z0-9-]{10,}|\bhooks\.slack\.com\/services\/[\w/]{20,}/g,
  "a sign-in token": /\beyJ[\w-]{10,}\.eyJ[\w-]{10,}\.|\bbearer\s+(?=[^\s"'`]*\d)[\w.~+/-]{16,}/gi,
  "a password in a web address": /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]{0,20}:\/\/[^\s/:@]{0,200}:[^\s/@]{1,200}@[\p{L}\p{N}.-]{0,200}/giu,
  // The value must hold a digit, because ordinary writing has "password: required". Only passwords may be all digits.
  "a password or key": new RegExp([
    /(?:password|passwd|passphrase|pwd)["'`*]*\s*[:=]\s*["'`*]*\s*(?=[^\s"'`]*\d)[^\s"'`<>{}$]{6,}/.source,
    /[\w-]{0,40}(?:secret|token|api[_-]?key|access[_-]?key|account[_-]?key|private[_-]?key|_key)[\w-]{0,40}["'`*]*\s*[:=]\s*["'`*]*\s*(?=[^\s"'`]*\d)(?=[^\s"'`]*[a-z])[^\s"'`<>{}$]{8,}/.source
  ].join("|"), "gi")
};

const EMAIL = /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]{1,64}(?:@|%40)(?:[\p{L}\p{N}-]{1,63}\.)+\p{L}{2,24}(?![\p{L}\p{N}])/giu;
// Addresses reserved for examples, the name in Git's own addresses, and images such as "icon@2x.png".
const NOT_AN_EMAIL = /(?:@|%40|\.)example\.(?:com|net|org)$|\.(?:example|test|invalid)$|^git@|@\d+x\.(?:png|jpe?g|gif|svg|webp)$/i;

const PHONE = /(?<![\p{L}\p{N}_./#-])(?:\+\d{1,3}(?:[ .-]?\(?\d{1,4}\)?){2,6}|\(?0\d{1,4}\)?(?:[ -]?\d{2,4}){2,4}|1[38]00[ -]?\d{3}[ -]?\d{3}|\(?[2-9]\d{2}\)?[ .-]\d{3}[ .-]\d{4})(?![\p{L}\p{N}_-]|\.\d)/gu;
const digitsIn = value => value.replace(/\D/g, "").length;

// Also the form where every slash became a dash, which some tools use for folder names.
const HOME_FOLDER = /(?:(?<![\w.-])\/(?:Users|home)\/|\/mnt\/[a-z]\/Users\/|\b[A-Z]:[\\/]+Users[\\/]+|(?<!\w)-Users-)([\p{L}\p{N}_][\p{L}\p{N}_.]*)/giu;
const NOBODY = ["shared", "public", "runner", "user", "username", "name", "you", "me"];

const PART = "(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)";
const PRIVATE_ADDRESS = new RegExp([
  `(?<![\\w.])(?:10\\.${PART}|192\\.168|172\\.(?:1[6-9]|2\\d|3[01])|169\\.254|100\\.(?:6[4-9]|[7-9]\\d|1[01]\\d|12[0-7]))\\.${PART}\\.${PART}(?![\\w]|\\.\\d)`,
  "(?<![\\w:])(?:f[cd][0-9a-f]{2}|fe80):[0-9a-f:]*:[0-9a-f]*(?![\\w:])",
  "(?<=:\\/\\/)[\\w.-]{1,200}\\.(?:local|lan|home\\.arpa)(?![\\w-]|\\.\\w)"
].join("|"), "gi");

const escape = text => text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
const wholeWord = pattern => new RegExp(`(?<![\\p{L}\\p{N}])${pattern}(?![\\p{L}\\p{N}])`, "giu");
// "Jo Smith" is also found as "jo-smith", as "JO_SMITH", and split over two lines.
const loosely = (words, each = escape) => {
  const parts = words.split(/[\s_-]+/).filter(Boolean);
  return wholeWord(parts.length ? parts.map(each).join("[\\s_-]+") : escape(words));
};
// "Jos-Laptop.local" is also found as "Jo's Laptop".
const computer = name => loosely(name.replace(/\.(?:local|lan|home)$/i, "").replace(/['’]/g, ""), part => escape(part).replace(/s$/i, "['’]?s"));

const matches = (text, pattern, isReal = () => true) =>
  [...text.matchAll(pattern)].filter(isReal).map(m => ({ from: m.index, to: m.index + m[0].length, value: m[0] }));
const isInside = (inner, outer) => inner.from >= outer.from && inner.to <= outer.to;

const hide = value => {
  const [, name, at] = value.match(/^(.+?)(@|%40)/) ?? [];
  const start = [...(name ?? value)], shown = start.length > (name ? 1 : 3) ? `${start[0]}…` : "…";
  return at ? `${shown}@…` : shown;
};

// `personal`: `{ email, blocked, allowed, computerName }`, from the owner's settings and this computer. All are needed,
// so that nothing is left unchecked by mistake: use "" or [] for one that is not set.
// Gives a list of `{ line, kind, shown }`, empty when the text is clean.
export function scan(text, { email, blocked, allowed, computerName }) {
  if (![text, email, computerName].every(v => typeof v === "string") || ![blocked, allowed].every(Array.isArray))
    throw new TypeError("the scan needs a text and every personal setting");
  // Invisible characters could split a word or key. None of them starts a new line.
  const clean = text.normalize("NFC").replace(/[\u00AD\u200B-\u200F\u2060\uFEFF]/g, "");
  const term = value => value.normalize("NFC");

  // The first kind that fits is the one reported.
  const found = [
    ...Object.entries(SECRETS).map(([kind, pattern]) => [kind, matches(clean, pattern)]),
    ["your email", email ? matches(clean, wholeWord(escape(term(email)).replace("@", "(?:@|%40)"))) : []],
    ["an email address", matches(clean, EMAIL, ([value]) => !NOT_AN_EMAIL.test(value))],
    ["this computer's name", computerName && !/^localhost$/i.test(computerName) ? matches(clean, computer(term(computerName))) : []],
    ["a home folder", matches(clean, HOME_FOLDER, m => !NOBODY.includes(m[1].toLowerCase()))],
    ["a private network address", matches(clean, PRIVATE_ADDRESS)],
    ["a phone number", matches(clean, PHONE, ([value]) => digitsIn(value) >= 9 && digitsIn(value) <= 15)],
    ["a blocked word", blocked.flatMap(word => matches(clean, loosely(term(word))))]
  ].flatMap(([kind, all]) => all.map(match => ({ kind, ...match })));

  const safe = allowed.flatMap(value => matches(clean, wholeWord(escape(term(value)))));
  const left = found.filter(f => !safe.some(s => isInside(f, s)));
  return left.filter((f, i) => !left.some((other, j) => j < i && isInside(f, other)))
    .sort((a, b) => a.from - b.from)
    .map(({ from, kind, value }) => ({ line: clean.slice(0, from).split(/\r\n|\r|\n/).length, kind, shown: hide(value) }));
}
