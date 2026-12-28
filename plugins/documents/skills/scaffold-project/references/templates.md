# templates.md — file templates for the private working-docs tree

Placeholders: `{{name}}` project slug, `{{purpose}}` one-liner, `{{docs-path}}`
working-docs dir (from the interview — never assumed), `{{date}}` today.
Adapt bracketed guidance notes and delete them from output; keep structure
and headings.

This skill only generates the PRIVATE tree. The public code repo, its
CLAUDE.md, and the `CLAUDE.local.md` bridge are generated later by
`/documents:plan-project`'s repo-setup milestone — see that skill's own
`references/templates.md` for those templates.

Table of contents:
1. Private CLAUDE.md
2. STATE.md
3. JOURNAL.md
4. Milestone template (with decision-gate table)
5. prompts/spec-review.md (five rituals)
6. ops/ starters
7. artifacts/ starter
8. issues/ starter (with issue template)

---

## 1. Private CLAUDE.md (full context)

```markdown
# CLAUDE.md — {{name}} working docs (PRIVATE)

> Read this first, every session. Conflicts with reality → STOP and flag.

## What this project is
[Full version, including the real learning/portfolio motivation.]

## Two-repo structure (target — public side not created yet)
- Public code repo: **not created yet.** Path, name, and stack get decided
  during `/documents:plan-project` and the repo gets created there, as one
  of its earliest milestones — do not assume a path or start writing code
  before that milestone exists and is reviewed. Once created: code-only
  history, sanitized CLAUDE.md, must NEVER reference this repo.
- Private (this repo): `{{docs-path}}` — full context, rituals,
  `ops/` (host specifics, env templates, exposure/monitoring/backup notes).
- Bridge: gitignored `CLAUDE.local.md`, created inside the public repo
  alongside it, will point here. Sensitivity flows ONE direction:
  private→public references allowed only.

## Scrub gate (standing rule)
[Copy verbatim from SKILL.md "The scrub gate" section.]

## Full context
[Everything the public CLAUDE.md omits: hosting, exposure decision + options,
monitoring/alert routing, backup strategy, plus the complete decisions table
with rationale ("chose X over Y because Z, revisit if W") and a
"Things we tried and rejected" section.]

## Standing behavioural rules for Claude
1. Critique gate  2. Session-start ritual  3. Session-end ritual (incl. scrub
confirmation for public files touched)  4. Settled decisions — flag, don't
undo  5. Disagreement calibration — reasons over verdicts, no performative
nitpicking  6. Security/citizenship check on every spec and change
[7. Optional: teaching mode — name the concept being practised, if the
project has a stated learning goal.]
[8. Optional: multi-agent lanes — when work is split across parallel
agents, each agent owns exactly one claimed task and one branch/worktree,
writes only its own STATE.md lane and lane-tagged JOURNAL entries, and
never edits another lane's task markers. The orchestrator (main session)
owns dispatch and integration; milestone sign-off stays single-threaded
and user-gated.]
```

## 2. STATE.md

```markdown
# STATE.md — overwrite every session, keep under 15 lines

**As of:** {{date}}, project kickstarted (setup stage only)

**What is true right now**
- Working-docs directory initialised at {{docs-path}} (private). No public
  code repo exists yet, no milestones drafted — this was scaffolding only.

**In flight**
[One row per lane. A solo session is just one lane. When running parallel
agents, each lane overwrites ONLY its own row — never another lane's.]
| Lane | Owner | Branch/worktree | Status |
|---|---|---|---|
| — | — | — | nothing in flight |

**Very next action**
[Orchestrator/main session owns this section.]
- Run `/documents:plan-project` to elaborate the idea, decide the stack, and
  draft the first milestones (including creating the public code repo).
```

## 3. JOURNAL.md

```markdown
# JOURNAL.md — append-only. Newest at the bottom. Never edit old entries.

Entry format:
- **Done:** finished (not attempted — finished)
- **Decisions:** what and WHY (rationale is the point)
- **Half-finished:** in flight, with file/branch pointers
- **Surprises:** anything that didn't behave as expected
- **Next:** the literal next command or step
- **Uncertain:** things Claude flagged as unsure (review these!)

When running parallel agents, tag each entry's heading with its lane —
`## Session N — date (lane: <name>)` — and re-read the file's tail before
appending so another lane's entry isn't overwritten. Solo sessions can
drop the tag.

---

## Session 1 — {{date}} (kickstart)
[First entry: that the working-docs tree was scaffolded (setup only, no code
repo yet), any stack/repo preferences the user volunteered (carry forward as
input to planning, don't act on them here), Next per STATE.md.]
```

## 4. Milestone template — milestones/NN-slug.md

```markdown
# Milestone NN — Title

**Status:** NOT STARTED — awaiting spec-review session
**Depends on:** …   **Blocks:** …

## Goal
[2-3 sentences: what done looks like and why it matters. Must stand alone as
a deliverable — "at the end of this, we have X and could stop here" — not an
internal step that only makes sense once a later milestone lands.]

## Acceptance criteria (definition of done)
- [ ] [Verifiable, includes any soak/unattended-run requirements]

## Decision gates (thresholds pre-committed — resolve with data)
| Gate | Metric | Threshold | Resolution path |
|---|---|---|---|
[Commit thresholds BEFORE seeing data. Near-misses decided explicitly.]

## Security review
[Required whenever this milestone adds/changes external-facing surface,
secrets, auth, or user input — list what was checked (new attack surface,
secret handling, input validation, dependency risk). If none of that applies,
say so explicitly: "Not applicable — no new surface/secrets/auth/input in
this milestone." Never leave this section silently blank.]

## Tasks
[Markers: [ ] todo, [x] done, [~] in progress, [!] blocked; a claimed task
tags its lane: `[~](lane: api)` — one lane per task, never touch another
lane's marker. Each task is one outcome an agent can finish in one session:
about 5 files, 300 changed lines excluding tests, at most 5 checks. Split
anything larger. Milestones that are far off may list titles only.]

- [ ] **T1: [Outcome in one sentence, no "and"]**
  - **Size:** S | M   **Type:** feature | bug | chore | docs | test | research
  - **Depends on:** none | T0 (reason, or "same file: path")
  - **May touch:** [files/dirs]
  - **Follow:** [existing code whose style to copy, or "none yet"]
  - **Done when:** [up to 5 checks, separated by semicolons]
  - **Prove it:** [command to run, or exactly what to look at]
  - **Not included:** [nearby work this task must leave alone]

**Waves:** 1: T1 · 2: …   [wave 1 has no dependencies; each later wave is
what the previous ones unblock. No two tasks in a wave may touch the same
file.]

## Execution plan (fill when tasks may run in parallel — omit for solo work)
- **Model:** solo | parallel (N lanes)
- **Task ownership:** every parallel task claims a lane and stays inside its
  "May touch" list. If two tasks in the same wave overlap, move the shared
  edit into a contract task or make one depend on the other; don't rely on
  merges to sort it out.
  | Task | Lane |
  |---|---|
  | … | … |
- **Contract tasks first:** shared types, interfaces, API shapes, file
  layout, hub-file entries (routes, navigation), and new dependencies land
  solo BEFORE the parallel split — workers build against
  settled contracts, not each other's guesses.
- **Integration:** one branch/worktree per task (`task/<nn>-<slug>`), one
  PR per task, merged in wave order; full verification gate after
  each merge and again before sign-off. The orchestrator integrates;
  workers never rebase against a moving main.

## Explicitly out of scope (deferred)
- … → M(NN+1)

## Risks raised at critique gate
_(filled by the dedicated spec-review session — run prompts/spec-review.md
against this file before any implementation)_

## Milestone summary (for user review — fill in at sign-off time)
[Plain-language recap of what was actually delivered, written for the user to
skim and check against reality — not a copy of the task list. Include: what
shipped, key decisions made or changed along the way, any deviations from the
original spec and why, and where to look (files/commits/URLs) to verify it
directly.]
- [ ] …

## Sign-off (required before Status: DONE)
- [ ] Acceptance criteria verified against actual behaviour, not assumed
- [ ] Decision gates resolved with real data (near-misses decided explicitly)
- [ ] Security review complete, or explicitly marked N/A with reason
- [ ] No open uncertainties, or each has an owner and a resolution path
- [ ] User has reviewed the Milestone summary above and approved closing
_(filled by the dedicated milestone sign-off session — run
prompts/spec-review.md's sign-off ritual against this file before closing.
The last box is the user's call, not Claude's — Status only moves to DONE
after the user has actually said so.)_
```

## 5. prompts/spec-review.md — the five rituals

```markdown
# Spec Review Prompt (its OWN session — no implementation allowed)

Read CLAUDE.md, STATE.md, and `milestones/NN-<name>.md`.
Your ONLY job is to find problems with this spec. Do not implement. Check:
1. Ambiguities — two reasonable engineers would read it differently.
2. Missing edge cases — inputs, failure modes, states ignored.
3. Sequencing risks — late discovery forces rework.
4. Over-scoping — belongs in a later milestone.
5. Conflicts — contradicts settled decisions in CLAUDE.md.
6. Steelman one alternative — strongest different approach; does it hold?
7. Security/citizenship — new path to any upstream API, wider public
   surface, secrets touched, or a security invariant weakened? AI paths too.
8. Parallel safety — if the spec's execution plan runs tasks concurrently:
   does any pair of tasks claim overlapping file scope? Are shared
   interfaces/types/API shapes sequenced to land first, solo? Is the
   integration order named, with one branch and one merge gate per task?
9. Task shape — for every fully written task: one outcome, small enough for
   one session, no open choices, provable by its "Prove it" line, and leaves
   the product working once merged? Name each task that fails and propose the
   split, merge, or missing decision.
10. Dependencies — does every "Depends on" have a real reason, are there any
    loops, do the waves match, and does any wave have two tasks touching the
    same file? Challenge chains an agreed contract would shorten.
Rank findings by severity. Zero findings across all categories is
suspicious; look harder. Finish by rewriting the milestone's "Risks raised
at critique gate" section.

---

# Milestone Sign-off Prompt (its OWN session — run before Status: DONE)

Read CLAUDE.md, STATE.md, and `milestones/NN-<name>.md`. Your job is to
verify and validate this milestone is actually finished, not just to check
that tasks are ticked. Check:
1. Acceptance criteria — walk each one against real, observed behaviour
   (run it, read the output, don't take a task checkbox's word for it).
2. Decision gates — each resolved with real data against its pre-committed
   threshold; any near-miss has an explicit decision recorded, not a fudge.
3. Security review — complete and matches what actually shipped, or
   explicitly N/A with a reason that still holds.
4. Deliverable check — does this milestone stand on its own (could ship or
   demo as-is), or did scope quietly leak into "finish next milestone first"?
5. Uncertainties — anything flagged during the milestone is resolved, or
   carries an owner and a resolution path in a later milestone.
6. Regressions — spot-check that this milestone didn't silently break an
   earlier milestone's acceptance criteria.
Write the "Milestone summary" section — plain language, for the user to
review, not a restated task list. Then present that summary to the user and
ask them directly to review and sign off; do not check that final Sign-off
box or move Status to DONE yourself. Fill in the rest of the "Sign-off"
checklist with the result of each check above. Only mark **Status: DONE**
once every box is genuinely checked AND the user has confirmed the summary —
an unresolved item, or a summary the user hasn't actually seen, means the
milestone stays open, however close it looks.

---

# Resume Prompt (start of every working session)

Read CLAUDE.md, STATE.md, the current milestone file, and the last two
JOURNAL.md entries. Summarise where we are in 5 lines and confirm the next
step. Do not touch code until the summary is confirmed correct.

---

# Session-End Prompt (end of every working session)

Overwrite STATE.md (max 15 lines), append a JOURNAL.md entry in the standard
format, update milestone task markers. List anything uncertain under
"Uncertain", and list any public-repo files touched with confirmation each
passed the scrub gate. Show the diffs.

---

# Parallel Dispatch & Integration Prompt (orchestrator session only — run
when a milestone's execution plan says parallel)

Read CLAUDE.md, STATE.md, and `milestones/NN-<name>.md`'s Execution plan.
Dispatch: for each unclaimed task whose dependencies have merged, spawn one
worker on its own branch/worktree (`task/<nn>-<slug>`). Brief each worker
with ONLY what its task needs — the relevant spec excerpt, the settled
decisions, and its declared file scope — never the whole planning history.
Workers claim their task by marking it `[~]` with their lane tag and writing
only their own STATE.md lane. Integrate: as branches return, merge in the
wave order, running the full verification gate after each merge
and resolving conflicts yourself — never ask a worker to rebase against a
moving main. Update task markers and JOURNAL as each lane lands. Workers do
not touch tasks outside their claim, do not edit another lane's state, and
do not mark the milestone DONE — sign-off stays single-threaded.
```

## 6. ops/ starters (private repo)

ops/README.md:
```markdown
# ops/ — host-specific material (PRIVATE, never mirrored publicly)

Belongs here: host paths and mounts, exposure/tunnel config, firewall/egress
rules, alert routing (webhook URLs), external monitor setup, backup
destinations + restore steps, .env templates with real variable names,
docker-compose.override.yml template. If it names a host, path, credentialed
URL, or topology — it lives here.
```

ops/env.template: one commented line per required variable, values empty,
with a header noting where to copy it (public repo's gitignored `.env`).

## 7. artifacts/ starter (private repo)

artifacts/README.md:
```markdown
# artifacts/ — research, findings, and instructions (PRIVATE)

Inputs that feed project and milestone definition: source material Claude or
the user gathered while scoping this project — competitor research, feasibility
findings, API/library evaluations, meeting notes, brainstorm dumps, reference
instructions to follow. Not the plan itself (that's the milestone files) and
not a decision log (that's JOURNAL.md) — this is the raw and processed
material a decision or milestone was built from.

Empty at scaffold time. `/documents:plan-project` and later planning sessions
add files here as research happens; name them by topic
(`<topic>-research.md`, `<topic>-findings.md`), not by date or session.
```

## 8. issues/ starter (private repo)

issues/README.md:
```markdown
# issues/ — bugs and incidents (PRIVATE)

One file per bug or incident, discovered during development or after
shipping (production/post-release). Not for planned work or milestone
tasks — those live in milestones/. Use `issues/NN-slug.md`, copied from
`issues/_template.md` in this directory — copy it per issue, do not link
back to it.

Empty at scaffold time.
```

issues/_template.md (copy per issue, do not edit this file in place):
```markdown
# Issue NN — Title

**Status:** OPEN | INVESTIGATING | FIXED | WONT-FIX
**Discovered:** {{date}}   **Severity:** low | medium | high | critical
**Context:** during development | post-release (production)

## Symptom
[What was observed — concrete, not a guess at cause.]

## Root cause
[Filled once known. "Unknown" is fine while investigating.]

## Fix / resolution
[What changed, or why WONT-FIX. Link commit/PR once fixed.]

## Follow-up
[Anything this surfaced that needs its own milestone or issue.]
```
