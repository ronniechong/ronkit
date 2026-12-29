# ronkit

Ronnie's Claude Code plugin marketplace — skills, slash commands, agents, and hooks, installable in two commands.

Plugins here are organized by **category**, not one-plugin-per-skill: each plugin is a scope (`documents`, `test`, ...) that groups related skills. This keeps slash invocation (`/plugin-name:skill-name` — plugin skills are always namespaced, even with zero name collisions) meaningful instead of repeating the same word twice.

## Installation

```bash
/plugin marketplace add ronniechong/ronkit
/plugin install <plugin-name>@ronkit
```

## Plugins

| Plugin | Version | Description | Install |
|---|---|---|---|
| `test` | 0.1.1 | Skills for testing and validating the ronkit marketplace itself | `/plugin install test@ronkit` |
| `documents` | 0.14.0 | Skills for managing project documentation | `/plugin install documents@ronkit` |
| `security` | 0.2.0 | Skills for information-risk security review | `/plugin install security@ronkit` |
| `development` | 0.1.0 | Skills for setting up development tooling and repo infrastructure | `/plugin install development@ronkit` |
| `factory` | 0.1.0 | Turns a planned milestone into GitHub issues that agents build, review and merge (in development — preparing a repo and creating issues work; agents do not run yet) | `/plugin install factory@ronkit` |

### test

- **`hello`** — smoke-test skill. After installing, trigger it with `/test:hello` or by asking to "test the ronkit marketplace" — it should reply with a fixed confirmation string.

### documents

- **`resume-later`** — keeps a project's living planning doc current across sessions, so clearing context between milestones never loses state. Trigger it either way:
  - **Say it**: mention you're wrapping up, pausing, or about to clear context. Claude may also raise it proactively when it notices a milestone just finished or the session's gotten long.
  - **Run it**: `/documents:resume-later` (type `/resume` and autocomplete will get you there)

  It finds your project's planning doc (asking if ambiguous), folds in anything undocumented (discoveries, decisions, milestone status), appends a concise History Log entry with a "what's next" note, flags any uncommitted git work, and asks for confirmation before it's safe to `/clear`.

- **`scaffold-project`** — sets up just the foundations: a private working-docs directory (full-context `CLAUDE.md`, `STATE.md`, `JOURNAL.md`, milestones, ritual prompts — including a parallel dispatch/integration ritual for splitting a milestone across concurrent agent lanes — `artifacts/` for research/findings/instructions that feed project and milestone definition, `issues/` for bugs and incidents found during and after development). This is a setup stage only — no code, and no public code repo, gets created here. Trigger it: `/documents:scaffold-project`, or ask to "start/kickstart/bootstrap a new project". Opens with a short interview (project name, purpose, working-docs location) before generating anything — it deliberately does not ask about tech stack or a public repo path, and screens answers for PII/sensitive details.

- **`plan-project`** — turns a scaffolded working-docs directory into an implementable plan through structured conversation: elaborates the idea, interrogates data sources and constraints, decides the tech stack, builds a risk register, and defines milestones as standalone deliverables with decision gates and a security review where applicable. The public code repo also gets created here, as one of the earliest milestones, once stack and scope are actually settled — not upfront at scaffold time. That milestone also asks whether the repo should get an [AGENTS.md](https://agents.md/) (cross-tool instructions readable by Cursor, Copilot, Gemini CLI, etc., not just Claude Code) — if yes, `CLAUDE.md` becomes a thin `@AGENTS.md` import plus Claude-specific rules, per Claude Code's own documented interop pattern. Tasks are sized so one agent can finish each in a single session (one outcome, the files it may touch, how to prove it works), then grouped into waves that show what can run at the same time. Milestones can carry an optional execution plan for parallel agent lanes — declared file scope per task, contract tasks sequenced first, one branch per lane — so a milestone's coding work can divide and conquer instead of running single-threaded. Each milestone closes only after a dedicated verification pass and the user's explicit sign-off against a plain-language summary — never on Claude's say-so alone. Trigger it: `/documents:plan-project`, or ask to plan, elaborate, or pressure-test a project — typically run right after `scaffold-project`.

- **`pathfinder`** — plans an idea that is too big for one session, as a map of questions answered one at a time. Each question is a discussion, a piece of research, something to try out, or an errand. Answers, reasons and findings are kept as Markdown in the project's private working docs, with a page you open by double-click that shows the map, what is ready for you, and how each decision was reached. Stop after any question and pick up later. When nothing is left to answer, `plan-project` turns the result into milestones. Trigger it: `/documents:pathfinder`, or say an idea feels too big to plan, or ask "what's the next question?". The checks and the page need [Node.js](https://nodejs.org/). Inspired by the `wayfinder` skill in [mattpocock/skills](https://github.com/mattpocock/skills).

- **`review-ai`** — reviews a technical document (system design, architecture, data schema, API spec — not a PRD) for AI usage, and if found, checks it against AI governance categories (data flow, vendor risk, security/guardrails, incident response, evaluation, plus escalation items like disclosure and regulatory mapping), producing a prioritized report for an engineering lead. Trigger it: `/documents:review-ai`, or ask to review a doc for AI governance or check for governance gaps. Read-only — never edits the source doc, gives a short summary in chat, and offers to write the full report to a file next to the doc reviewed.

### security

- **`audit-pii`** — audits a repo for information risk before it goes public: exposed secrets/credentials, PII, sensitive operational details (hostnames, internal repo references), and conversational comments that leak process or names. Produces a severity-ranked report and prioritized, phased remediation (secrets/PII first, then operational refs, then comment cleanup) — never edits or commits without explicit approval. Trigger it: `/security:audit-pii`, or ask to check a repo for secrets, PII, or sensitive leaks before pushing or making it public.

### development

- **`setup-doclapse`** — generates a `.github/workflows/doc-lapse.yml` for a repo adopting [doc-lapse-action](https://github.com/ronniechong/doc-lapse-action) (a documentation-drift-detection GitHub Action). Asks for the target repo (absolute path), checks whether the Action is already configured somewhere in the repo's workflows and pauses with an abort/overwrite/write-fresh choice if so, shows doc-lapse-action's own compatibility table to inform the LLM provider/model choice, runs a two-tier config interview (essentials always, ~8 advanced inputs behind one opt-in gate), and pins the workflow to the latest published release tag (resolved live, no GitHub API/token required). Writes the file only — no git commands, no secret handling. Trigger it: `/development:setup-doclapse`, or ask to set up, add, or wire up doc-lapse-action for a repo.

### factory

In development. The planning half works today — issues are created only after you approve them, and nothing runs the tasks yet. See [plugins/factory/README.md](plugins/factory/README.md) for the posting checks and what is still to come.

- **`setup`** — prepares a repo for the factory: checks that Git would really push to a github.com repo your login owns and that commits would use your configured email, saves the install/test/lint/build commands, and creates the labels on GitHub. Runs only when you type `/factory:setup`.
- **`load`** — turns a planned milestone into GitHub issues: drafts the tasks, asks every open question together, shows the tasks and waves for approval, checks the exact texts twice (a pattern scan and a read-only agent) before anything is posted, then creates the milestone, issues and "blocked by" links. Run it: `/factory:load <milestone file or name>`.
- **`config`** — shows every factory setting with where its value comes from (`~/.ronkit/config.json` vs `.ronkit/config.json`), and changes one, refusing mistakes by name. Trigger it: `/factory:config`, or ask to see or change a factory setting, such as "work on two tasks at once".

Created issues carry labels, a parent and "blocked by" links, so they can be built by hand. Needs [Node.js](https://nodejs.org/) 22+ and `gh` signed in to github.com.

## Updating

```bash
/plugin marketplace update ronkit
```
then reinstall the plugin you want to refresh.

## Local development

From the repo root:

```bash
claude
/plugin marketplace add .
/plugin install <plugin-name>@ronkit
# after changes:
/plugin uninstall <plugin-name>@ronkit
/plugin install <plugin-name>@ronkit
```
