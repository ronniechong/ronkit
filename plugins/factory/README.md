# factory

A small software factory for Claude Code. It takes a planned milestone, turns it into GitHub issues, and — once finished — has agents build, review and merge each one, asking a person only when the agents cannot resolve something themselves.

**In development.** What works today: preparing a repo, planning a milestone with you, and creating its issues on GitHub. The issues can be built by hand; nothing runs them yet.

## Install

```bash
/plugin install factory@ronkit
```

## Requires

- [Node.js](https://nodejs.org/) 22 or later
- the [GitHub CLI](https://cli.github.com/) (`gh`), signed in to github.com
- a GitHub repo owned by the signed-in login, with issues turned on

## Commands

| Command | What it does |
|---|---|
| `/factory:setup` | Prepares a repo. Run once; running it again changes nothing that is already right. |
| `/factory:load <milestone>` | Turns a milestone into issues — only after you approve the drafts. |
| `/factory:config` | Shows every setting and where it comes from, and changes one. |

`setup` and `load` start only when you type them, never on their own.

## `/factory:setup`

Before anything changes, it checks that Git would really push to a repo on github.com that your login owns, and that commits would use the email you set once in `~/.ronkit/config.json`. A repo on another host, owned by someone else, or with the wrong email is refused, and it says what to fix without printing the address or the email.

It then asks for the install, test, lint and build commands and for words that must never be posted (they stay in a file on this computer), shows what will be created, and waits for your yes. After that it creates `.ronkit/` — kept out of Git through `.git/info/exclude` — and the labels on GitHub, and runs each command once so a broken one is found before tasks depend on it.

## `/factory:load`

Claude reads the milestone once and writes a draft of its tasks. A script checks the draft against size and shape limits and refuses loops and clashes. Every open question is asked together; then the tasks, their waves and any warnings are shown for your approval.

After your yes it creates the GitHub milestone, a parent issue per deliverable, one issue per task, and the "blocked by" links between them. Every task starts in **Backlog** — a `status:*` label holds each task's status — and moves to **Ready** only when everything is confirmed on GitHub. If it is interrupted, run it again: it looks at what already exists and adds only what is missing.

## Before anything is posted

Your approval is tied to the exact texts — change one letter and every check runs again.

1. **A script** scans each text and title for secrets, email addresses, phone numbers, home folder paths, private network addresses, and your blocked words.
2. **A read-only agent** (Haiku) reads the same texts for people, private details and conversations — the things only a reader notices.

One function posts to GitHub, and it always scans first, even a text that already passed. Text that would act on GitHub — `@names`, links to other issues, "closes #12", hidden comments — is made harmless. Drafts carry the technical reason for a decision, never who made it.

## Settings

`/factory:config` shows every setting with its value and source: built-in defaults, `~/.ronkit/config.json` (all your projects), or `.ronkit/config.json` (one repo). It refuses unknown names, wrong types and out-of-range numbers by name, and never prints private values such as your email or your blocked words — only "set" or "not set".

## Not available yet

- `/factory:run`, `/factory:stop`, `/factory:task` and `/factory:status` — nothing starts tasks, so there is nothing to stop or resume
- the agents that build, review, test and merge each task
- comments the factory posts itself, such as a task needing you or a new attempt
- the local dashboard
- automatic merging of task pull requests
