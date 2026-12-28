// Reads a planning folder into plain data. Anything it cannot understand is
// reported as a problem, never dropped.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const KINDS = ["discuss", "research", "prototype", "errand"];
export const STATUSES = ["open", "working", "answered", "left-out"];
const SURE = ["confirmed", "likely", "unknown"];
const SECTIONS = ["Question", "Answer", "Earlier answers", "Options considered", "Findings", "Conversation"];
const ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;

const list = text => text.split(",").map(x => x.trim()).filter(Boolean);

function frontmatter(text, file, problem) {
  const m = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text);
  if (!m) {
    problem(file, "has no settings block (--- lines) at the top");
    return [{}, text];
  }
  const meta = {};
  for (const line of m[1].split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue;
    const kv = /^([a-z]+):\s*(.*)$/.exec(line);
    if (!kv) { problem(file, `cannot read the settings line "${line}"`); continue; }
    if (kv[1] in meta) problem(file, `sets "${kv[1]}" twice`);
    // A title may contain "#"; other values may be followed by a comment.
    meta[kv[1]] = kv[1] === "title" ? kv[2].trim() : kv[2].replace(/(^|\s)#.*$/, "").trim();
  }
  return [meta, text.slice(m[0].length)];
}

// Splits on headings of one level, ignoring headings inside code fences.
function split(body, level) {
  const mark = "#".repeat(level) + " ", parts = [];
  let fence = false, now = { name: null, lines: [] };
  for (const line of body.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (!fence && line.startsWith(mark)) {
      parts.push(now);
      now = { name: line.slice(mark.length).trim(), lines: [] };
    } else now.lines.push(line);
  }
  parts.push(now);
  return parts.map(p => ({ name: p.name, text: p.lines.join("\n").trim() }));
}

function sections(body, known, file, problem) {
  const found = {}, [intro, ...rest] = split(body, 2);
  for (const { name, text } of rest) {
    if (!known.includes(name)) problem(file, `has an unknown section "${name}"`);
    else if (name in found) problem(file, `has the section "${name}" twice`);
    else found[name] = text;
  }
  return [intro.text, found];
}

// Bullets, with indented lines joined to the bullet above.
function bullets(text = "", file, where, problem) {
  const out = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    if (line.startsWith("- ")) out.push(line.slice(2).trim());
    else if (/^\s/.test(line) && out.length) out[out.length - 1] += "\n" + line.trim();
    else problem(file, `cannot read this line in "${where}": "${line}"`);
  }
  return out;
}

function parsed(text, file, where, problem, pattern, example, make) {
  return bullets(text, file, where, problem).flatMap(item => {
    const m = pattern.exec(item);
    if (m) return [make(m)];
    problem(file, `cannot read this item in "${where}": "${item.split("\n")[0]}". Write it as: ${example}`);
    return [];
  });
}

// Takes a "Label: ..." line out of a text. Returns [rest, value or null].
function pull(text, label) {
  const re = new RegExp(`^\\*\\*${label}:\\*\\*[ \\t]*([\\s\\S]*)$`, "m"), m = re.exec(text);
  return m ? [text.slice(0, m.index).trim(), m[1].trim() || null] : [text.trim(), null];
}

function realDate(day, time = "00:00") {
  const d = new Date(`${day}T${time}:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(`${day}T${time}`);
}

function readQuestion(id, text, problem) {
  const file = `questions/${id}.md`, bad = (f, m) => problem(f, m, id);
  if (!ID.test(id)) bad(file, "needs a file name of lowercase words joined by hyphens");
  const [meta, body] = frontmatter(text, file, bad);
  const [intro, s] = sections(body, SECTIONS, file, bad);
  if (intro) bad(file, "has text before the first section");
  for (const key of Object.keys(meta))
    if (!["title", "kind", "status", "after"].includes(key)) bad(file, `has an unknown setting "${key}"`);
  if (!meta.title) bad(file, "has no title");
  if (!KINDS.includes(meta.kind)) bad(file, `needs a kind: ${KINDS.join(", ")}`);
  if (!STATUSES.includes(meta.status)) bad(file, `needs a status: ${STATUSES.join(", ")}`);
  const after = /^\[(.*)\]$/.exec(meta.after ?? "[]");
  if (!after) bad(file, 'needs "after" written as [one, two]');

  let findings = s.Findings ?? "", notes = null;
  findings = findings.replace(/^Full notes:.*$/m, line => {
    const m = /\(\.\.\/research\/([a-z0-9-]+\.md)\)\s*$/.exec(line);
    if (m) notes = m[1];
    else bad(file, "has a full notes line it cannot read. Write it as: Full notes: [name](../research/name.md)");
    return "";
  });

  const [answer, why] = pull(s.Answer ?? "", "Why");
  const [lead, ...past] = split(s["Earlier answers"] ?? "", 3);
  if (lead.text) bad(file, 'needs each earlier answer under its own "### date" heading');
  return {
    id, file, title: meta.title ?? id, kind: meta.kind, status: meta.status,
    after: after ? [...new Set(list(after[1]))] : [],
    question: s.Question ?? "", answer, why, notes,
    earlier: past.map(({ name, text }) => {
      const [old, because] = pull(text, "Changed because");
      if (!realDate(name)) bad(file, `has an earlier answer with a bad date "${name}"`);
      if (!because) bad(file, `has an earlier answer (${name}) with no "**Changed because:**" line`);
      return { on: name, answer: old, because };
    }),
    options: parsed(s["Options considered"], file, "Options considered", bad,
      /^\*\*(.+?)\*\*( \(chosen\))?: ([\s\S]+)$/, "- **Name** (chosen): note",
      ([, name, chosen, note]) => ({ name, note, chosen: Boolean(chosen) })),
    findings: parsed(findings, file, "Findings", bad,
      /^\*\*(confirmed|likely|unknown):\*\* ([\s\S]+)$/i, `- **${SURE.join("|")}:** text, then an indented "Source:" line`,
      ([, sure, rest]) => {
        const at = rest.search(/^Source:/m), text = (at < 0 ? rest : rest.slice(0, at)).trim();
        const from = at < 0 ? "" : rest.slice(at + 7).trim(), link = /^\[(.+)\]\((\S+)\)$/.exec(from);
        if (!from) bad(file, `has a finding with no source: "${text.split("\n")[0]}"`);
        if (link && !/^https?:\/\//.test(link[2])) bad(file, `has a source link that is not a web address: "${link[2]}"`);
        return { text, sure: sure.toLowerCase(), source: link ? link[1] : from, url: link ? link[2] : null };
      }),
    talk: parsed(s.Conversation, file, "Conversation", bad,
      /^(\d{4}-\d\d-\d\d) (\d\d:\d\d) \*\*(.+?):\*\* ([\s\S]+)$/, "- 2026-01-10 09:05 **Claude:** text",
      ([, day, time, who, text]) => {
        if (!realDate(day, time)) bad(file, `has a conversation line with a bad date "${day} ${time}"`);
        return { at: `${day} ${time}`, who, text };
      })
  };
}

function readMap(text, problem) {
  const file = "map.md", [meta, body] = frontmatter(text, file, problem);
  if (!meta.project) problem(file, "has no project name");
  const [intro, s] = sections(body, ["Destination", "Not clear yet", "Left out on purpose"], file, problem);
  if (intro) problem(file, "has text before the first section");
  const [title, ...rest] = (s.Destination ?? "").split("\n");
  if (!title) problem(file, "has no destination");
  return {
    project: meta.project ?? "", destination: { title, text: rest.join("\n").trim() },
    fog: parsed(s["Not clear yet"], file, "Not clear yet", problem,
      /^\*\*(.+?)\*\*(?: \(after: ([^)]*)\))?: ([\s\S]+)$/, "- **Title** (after: question-name): note",
      ([, title, after, note]) => ({ title, note, after: list(after ?? "") })),
    outside: parsed(s["Left out on purpose"], file, "Left out on purpose", problem,
      /^\*\*(.+?)\*\*: ([\s\S]+)$/, "- **Title**: why", ([, title, why]) => ({ title, why }))
  };
}

const markdown = dir => existsSync(dir)
  ? readdirSync(dir, { withFileTypes: true }).filter(f => f.isFile() && f.name.endsWith(".md")).map(f => f.name).sort()
  : [];

// Returns { map, questions, research, raw, problems }. `raw` is every file's text, for the secret scan.
export function readPlanning(dir) {
  const problems = [], raw = {};
  const problem = (file, message) => problems.push({ file, message });
  const load = file => (raw[file] = readFileSync(join(dir, file), "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n"));
  const mapFile = existsSync(join(dir, "map.md"));
  if (!mapFile) problem("map.md", "is missing");
  const map = mapFile ? readMap(load("map.md"), problem) : null;
  const questions = markdown(join(dir, "questions")).map(f => readQuestion(f.slice(0, -3), load(`questions/${f}`), problem));
  const research = markdown(join(dir, "research"));
  research.forEach(f => load(`research/${f}`));
  return { map, questions, research, raw, problems };
}
