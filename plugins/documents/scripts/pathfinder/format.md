# The planning files

```
<working docs>/planning/
├── map.md             # destination, not clear yet, left out on purpose
├── questions/<id>.md  # one per question
├── research/<id>.md   # full notes, only when research is long
└── pathfinder.html    # written by the script, never by hand
```

All of it is committed. An `<id>` is lowercase words joined by hyphens that
say what the question is about, such as `who-first`. Do not number them: the
order comes from `after`. The script reports anything it cannot read, so follow the
formats exactly. Indent a line by two spaces to continue the item above it.

## map.md

```markdown
---
project: recipe-box
---
## Destination
Reviewed plan for version 1
One household can use it every day.

## Not clear yet
- **Sharing with other families** (after: signin): depends on how sign-in works

## Left out on purpose
- **Meal planning**: useful, but a separate product
```

The first line under Destination is its short name; the rest describes it.
`(after: ...)` is optional and takes question ids separated by commas.

## questions/<id>.md

Only `## Question` is needed at first. Add the others as they fill up.

```markdown
---
title: Who is it for first?
kind: discuss
status: answered
after: []
---
## Question
One household, or many separate users from the start?

## Answer
One household.

**Why:** every other choice gets simpler.

## Earlier answers
### 2026-01-02
Many users.

**Changed because:** it needed support from day one.

## Options considered
- **One household** (chosen): simple sign-in and storage
- **Many users**: needs accounts, limits and support

## Findings
Full notes: [import rules](../research/import-rules.md)

- **Confirmed:** Many recipe pages include machine-readable data.
  Source: [Structured data docs](https://example.com/docs)
- **Unknown:** How often pages change their format.
  Source: No reliable source found

## Conversation
- 2026-01-10 09:05 **Claude:** Recommended one household.
- 2026-01-10 09:12 **You:** Agreed. My family is the test group.
```

| Setting | Values |
|---|---|
| `kind` | `discuss`, `research`, `prototype`, `errand` |
| `status` | `open`, `working`, `answered`, `left-out` |
| `after` | ids this question must come after, such as `[who-first, storage]` |

- "Ready" and "waiting" are worked out from `after`. Never write them.
- Keep the answer short and put **Why** last. Options go under "Options
  considered", not in the answer. Anything left to settle becomes a question
  or goes under "Not clear yet".
- `answered` needs an answer and a **Why**. `left-out` needs a **Why**.
- Every finding needs a source: **Confirmed**, **Likely** or **Unknown**.
- Times are the user's local time, 24-hour. Get the real time with
  `date '+%Y-%m-%d %H:%M'`; do not guess it.
- In Conversation, **You** is the user. Use **Claude** and **Research agent**
  for the others.
