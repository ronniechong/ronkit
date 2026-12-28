---
name: plan-project
description: Turn a scaffolded working-docs directory into an implementable plan through structured conversation — elaborate the idea, interrogate data sources and constraints, decide the tech stack, build a risk register, define milestones with pre-committed decision gates, and populate the working-docs files (CLAUDE.md decisions table, STATE.md, JOURNAL.md, milestone specs) as decisions land. This is also where the public code repo gets created, as one of the earliest milestones — scaffold-project deliberately does not create it. Use when the user wants to plan, elaborate, validate, or pressure-test a project; asks "what are the risks/unknowns/oversights", "let's continue planning", "help me think this through", "what stack should this use", or wants milestone docs drafted or the working docs populated; or right after /documents:scaffold-project has run. Works on any project using the two-repo working-docs structure (a CLAUDE.local.md pointing at a work-docs directory is the tell), and can adopt projects that don't have it yet by suggesting /documents:scaffold-project first.
---

# plan

A structured planning conversation that ends with populated working docs and a
reviewable first milestone — not just talk. The scaffold gives empty vessels;
this skill fills them, decision by decision, **writing as it goes**.

## Ground rules for the conversation

- **Write during the session, not at the end.** When a decision lands, record
  it in the relevant file (CLAUDE.md decisions table, milestone doc, JOURNAL)
  in the same exchange. If the session ended abruptly, nothing should be lost.
- **Rationale is the point.** Every decision is recorded as "chose X over Y
  because Z, revisit if W" — never a bare choice.
- **Disagree with reasons; agree briefly.** Raise at least one risk, gap, or
  alternative per proposal (critique gate). No performative nitpicking; no
  uncritical agreement.
- **Pre-commit thresholds.** When a decision depends on unknown data, don't
  debate it — define a measurable gate with a threshold committed BEFORE the
  data exists, and a spike/metric to resolve it. Near-threshold results get an
  explicit decision, never a fudge.
- **Scrub gate.** Anything destined for the public repo is host-neutral, free
  of PII and sensitive detail. Full versions live in the private docs. This
  includes comments and commit messages, not just file content — never
  conversationally attribute a decision to the owner by name, and never
  reference the private repo's files (JOURNAL, STATE.md, work-docs,
  ops/runbook.md) from the public repo. See scaffold-project's "The scrub
  gate" section for the full rule and the mechanical check.

## Size check first

Look for `planning/map.md` in the working docs.

- **Map finished** (every question settled, nothing "Not clear yet"): read
  the answers and treat them as settled. Skip what they cover and go on to
  the risk register and milestones.
- **Map unfinished:** say so and suggest `/documents:pathfinder` to continue
  it. If the user would rather go ahead, list what is still unanswered as
  risks.
- **No map:** plan here as normal. If elaborating turns up more than about
  eight open questions, or some that can't be asked properly yet, suggest
  `/documents:pathfinder` once and let the user choose. Say nothing about it
  for smaller projects.

## The planning arc (adapt order to the user; skip what's already done)

### 0. Repo & stack — the earliest milestone, not a pre-req interview
If the project only has a working-docs directory so far (scaffold-project's
output — a `CLAUDE.local.md` bridge pointing at nothing, or no public repo at
all), stack and the public code repo do NOT get decided in a quick upfront
Q&A. They get decided as part of elaboration/interrogation below, then
**captured as the project's first milestone** (typically Milestone 01,
"Repo & stack setup" or folded into whatever M01 already covers if the first
real milestone is small enough to absorb it) with its own acceptance
criteria: stack chosen and recorded with rationale, public repo created at an
agreed path, hygiene files (`.gitignore`, README stub) in the first commit,
sanitized public CLAUDE.md written, `CLAUDE.local.md` bridge wired up and
gitignored, private CLAUDE.md's "Two-repo structure" section updated from
"not created yet" to the real path. Use `references/templates.md` in this
skill for the public tree, CLAUDE.md, and bridge file content once the
milestone reaches implementation — do not generate them during the planning
conversation itself, they belong to the milestone's own task list.

As part of this milestone's interview, ask whether the public repo should
also get an `AGENTS.md` (the https://agents.md/ cross-tool convention — lets
Cursor, Copilot, Gemini CLI, etc. read the same project instructions Claude
does, not just Claude Code). Default answer for portfolio/shareable projects
is yes; a throwaway/private-only project may reasonably say no. If yes,
CLAUDE.md becomes a thin `@AGENTS.md` import plus Claude-specific rules
(Claude Code's documented interop pattern) rather than a standalone file —
see `references/templates.md` §2-3 for both branches. AGENTS.md passes the
same scrub gate as CLAUDE.md: host-neutral, no work-docs paths or private-repo
existence, code-repo paths are fine.

This still passes the critique gate and gets a real spec-review session like
any other milestone — "we're building the repo" is not exempt from having
acceptance criteria just because it produces no user-facing feature.

### 1. Elaborate
Interview until the idea has edges: what it does, for whom, what "done" means,
what the user actually wants to learn or showcase (the real product may be the
skill acquired — record that motivation privately). Capture explicit
priorities (e.g. security, API politeness, cost) as ranked constraints.

### 2. Interrogate reality
Identify every external dependency — APIs, data sources, platforms — and for
each, list what is UNKNOWN: rate limits, update cadence, field availability,
auth quirks, licensing/attribution. Anything that could reshape the design
becomes a **spike**: a small time-boxed investigation with named questions,
each tied to the decision it unlocks. Draft the spike as milestone 01 with a
findings-report structure (measured numbers → decision matrix → planning
resolution) so results mechanically update the plan.

If there are 3+ external dependencies to research, spawn one Explore/
general-purpose agent per dependency in parallel (each digging into that
dependency's rate limits, auth, licensing) rather than researching them one
at a time — fold the returned findings into the UNKNOWN list yourself. For
1-2 dependencies, a single direct lookup is faster than the spawn overhead.

### 3. Risk register
Sweep for risks in layers: data/dependency unknowns, platform/hosting,
security exposure, legal/licensing, scope traps, and the human factor
(motivation, competing projects). Rank by damage. Every risk gets a
mitigation, an owner milestone, or an explicit "accepted" with reason.
Rerun a lighter sweep ("any oversights?") after major decisions land.

For the first full sweep, the layers are independent lenses on the same
project — consider running 2-4 of them (e.g. security exposure, legal/
licensing, platform/hosting) as parallel agents against the elaborated idea
and interrogation findings, then merge results into one ranked register
yourself. Skip this for the lighter re-sweeps after decisions land; those
are quick enough to do directly.

### 4. Milestones
Slice into milestones that are each a **standalone deliverable** — something
that works and is worth having on its own, not an internal checkpoint that
only makes sense once a later milestone exists. If a candidate slice can't be
described as "at the end of this, we have X and could stop here," it's not a
milestone boundary yet — merge it into its neighbour or resequence.

Each milestone spec has: goal, verifiable acceptance criteria (including
soak/unattended requirements where relevant), decision-gate tables, a
**security review item** whenever the milestone adds/changes external
surface, secrets, auth, or user input (state it explicitly even when N/A, with
a one-line reason — never a silent omission), explicit out-of-scope list, an
empty "Risks raised at critique gate" section, and a **Sign-off** checklist
that must be completed before Status can move to DONE (acceptance criteria
verified against real behaviour, decision gates resolved with real data,
security review complete or explicitly N/A, no open uncertainties). A
milestone is not closed by checking off tasks — it closes when it's been
verified and validated against its own acceptance criteria, AND the user has
reviewed a plain-language **milestone summary** (what shipped, decisions
made, deviations, where to look) and actually said so. Claude checks its own
boxes; only the user checks the last one.

**Shape every task so one agent can finish it in one session.** Write each
in the task format from the milestone template (scaffold-project's
`references/templates.md` §4; if the project's own `milestones/` template
predates that format, use the fields listed here). A task is ready when:

1. **One outcome** — its title is one sentence with no "and".
2. **Small** — about 5 files and 300 changed lines excluding tests, and at
   most 5 "Done when" checks. These are estimates to prompt a split, not
   targets to fill.
3. **Nothing left to decide** — open choices are settled now or asked now.
4. **Stands alone** — names the files it may touch, the existing code whose
   style to follow, and what is out of scope.
5. **Provable** — by a command or a specific observable check.
6. **Leaves the product working** once merged, even if the feature is
   incomplete.

Fields: title, size (S/M), type, depends on (with the reason), may touch,
follow, done when, prove it, not included.

| If a task is | Then |
|---|---|
| Too big | Split by what the user can do, not by technical layer |
| A wide mechanical change that can't be split that way | Add the new form beside the old, move callers over in batches, remove the old form last |
| Too uncertain | Make it a `research` task whose result is a written answer in the private docs' `artifacts/`; plan what follows once it lands |
| Too small to be worth its own review | Merge it with a related task |

Only detail tasks for the next milestone or two. Later milestones keep a goal
and rough task titles until they are close, because earlier results change
them.

Before calling a milestone drafted, show the user the task list grouped into
**waves**: wave 1 is every task with no dependencies, wave 2 is what those
unblock, and so on. Challenge long chains. If a task only needs an agreed
shape from another, settle the shape in a contract task and drop the
dependency. This is worth doing even for solo work: when one task gets stuck,
the others can still move.

Then compare the "May touch" lists inside each wave. The usual clash is a
**hub file** that every feature edits: routes, navigation, `package.json`,
an index of exports. Have an early contract task add the entries or
placeholders the later tasks need, so they can leave the hub file alone. If
that isn't practical, make one task depend on the other with the reason
"same file: <path>" and redraw the waves.

When a milestone's tasks could run concurrently, record an **execution
plan** in the spec: which tasks are parallel-safe (disjoint file scope —
state the files/dirs each task may touch, don't imply it), which are
serial, and which are **contract tasks** — shared types, interfaces, API
shapes, file layout, hub-file entries, new dependencies — that must land
first, solo, before the parallel split. Name the integration order and the
merge gate (one branch/worktree per task, one PR each, full verification
gate per merge). Parallelism only earns its keep when file scopes are disjoint — if two candidate tasks
touch the same files, sequence them rather than hoping merges sort it out.
Default to solo for small milestones; orchestrating two half-day tasks
costs more than it saves. Sign-off and integration stay single-threaded
either way — they're the synchronization point, not a bottleneck.

Each milestone spec is reviewed in a DEDICATED spec-review session (see the
project's prompts/spec-review.md) before implementation — offer to run it.
Closing a milestone gets its own dedicated pass too (the sign-off ritual in
the same file): write the summary, present it, and wait for the user's
explicit sign-off before touching Status — don't fold this into a routine
session-end and don't mark DONE on Claude's own say-so.

**While slicing, don't guess past ambiguity.** If a milestone boundary,
dependency, scope call, or "is this security-relevant" judgment is genuinely
unclear, stop and ask the user before locking it in — flag it as a question,
not a footnote.

### 5. Populate and close
By the end of planning: CLAUDE.md carries the settled-decisions table
(including stack, once decided), security invariants, and verified external
facts; STATE.md points at the true next action; JOURNAL.md has the session's
entry (decisions + rationale + surprises + uncertainties that are related to
the project. Don't record any unrelated notes or observations); milestone 01
(the repo/stack setup milestone, if this project hasn't got a code repo yet)
or the next undrafted milestone is drafted and awaiting review. Keep the
JOURNAL.md entry short and to the point as this will grow. Read the project's
session-end ritual and follow it.

## Behaviours that make this skill worth invoking

- Convert vague preferences into recorded, revisitable decisions.
- Name the trade-off the user is implicitly making and check they mean it.
- When the user defers a decision, record BOTH options and the criteria that
  will decide, at the milestone where it must be resolved.
- When findings arrive (spike reports, measurements), resolve gates against
  pre-committed thresholds, amend milestone scope, and update the files —
  don't just discuss.
- If the project has a stated learning goal, name the concept each piece of
  work teaches as it comes up (teaching mode).
- Periodically ask: "is this in the doc, or just in the chat?" — anything
  worth keeping gets written.
