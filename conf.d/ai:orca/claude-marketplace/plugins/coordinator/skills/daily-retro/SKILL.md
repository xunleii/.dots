---
name: daily-retro
description: Reviews a day of the Orca floating-window coordinator's work (runs, tasks, owner sessions), records what worked and what stalled, updates memory and topic notes, proposes changes to its own instructions and writes the next session's handoff. Use for the scheduled evening retro, or when the owner asks for a retro, a review of the day, what went wrong today, or to tidy the coordinator's memory.
user-invocable: false
allowed-tools: Bash("${CLAUDE_SKILL_DIR}/scripts/collect_day.py" *) Bash("${CLAUDE_SKILL_DIR}/scripts/collect_day.py")
---

# Daily retro

Run it yourself: it is the coordinator's one exception to "dispatch, don't do" (no run, task or
worker). Read-only on the outside world: no external action. Work from the coordinator folder
(the session's working directory, `~/.orca/floating`); paths below are relative to it.
Formats for every file below: [references/formats.md](references/formats.md).

## 1. Collect

Run `"${CLAUDE_SKILL_DIR}/scripts/collect_day.py" [YYYY-MM-DD]` (default today). It prints the
day's runs (task status, deps, worker outcome) and floating-window sessions (owner messages only),
and writes condensed transcripts to `retro/transcripts/<date>/`. For a detail, `grep -n` those
files and read only the lines around the hit, never a whole transcript: they are long.

## 2. Recheck

For each MR or ticket the day mentions, read its current state through the existing MCP tools.
These states, not what the chats said, go into notes and handoff. A tool that fails: write
"not rechecked" and go on.

## 3. Record

- `retro/lessons.md`: what worked and what stalled (owner corrections, back-and-forth, failed or
  abandoned tasks, silent workers, external actions without a grant). At most 5 new lessons:
  few solid ones beat many weak ones. A known lesson gets `seen xN`, never a duplicate.
- Auto memory: owner decisions, corrections and preferences that matter beyond today, in its
  usual one-fact-per-file format. Update rather than duplicate; delete facts proven wrong.
- `retro/topics/<ticket-or-slug>.md`: one note per subject touched today; update, never rewrite.
  Notes closed for more than 14 days move to `retro/topics/archive/`.
- A live state (pod in error, deployed config) goes stale: write it as "seen <date>, not
  rechecked", and never turn it into an action the owner did not ask for.
- No secret and no third party's personal data anywhere. Cite sources as `src: <sessionId>`.

## 4. Propose

A lesson that needs a change to the coordinator's `CLAUDE.md`, this plugin or settings: append
a `pending` entry to `retro/proposals.md`. Never apply it: the owner approves at the next session.

## 5. Hand off and close

1. Rewrite `retro/handoff.md` whole, under 40 lines: every new session loads it.
2. Append one line to `retro/journal.md`.
3. Delete `retro/transcripts/` folders older than 7 days (rebuilt from the sessions on demand).
4. Reply in 3–5 lines in the owner's language: lessons, proposals, what needs the owner.
