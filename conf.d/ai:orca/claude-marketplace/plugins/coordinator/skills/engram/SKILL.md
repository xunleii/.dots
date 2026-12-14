---
name: engram
description: Reviews a day of the Orca floating-window coordinator's work (runs, tasks, owner sessions), records what worked and what stalled, updates memory and topic notes, proposes changes to its own instructions and writes the next session's handoff. Use for the scheduled evening run, or when the owner asks for an engram, a retro (rétro), a review of the day, what went wrong today, or to tidy the coordinator's memory.
user-invocable: false
allowed-tools: Bash("${CLAUDE_SKILL_DIR}/scripts/engram.py" *)
---

# Engram

Run it yourself: it is the coordinator's one exception to "dispatch, don't do" (no run, task or
worker). Read-only on the outside world: no external action. Work from the coordinator folder
(the session's working directory, `~/.orca/floating`); paths below are relative to it.
Formats for every file below: [references/formats.md](references/formats.md).

`scripts/engram.py` owns everything countable: dates, counts, thresholds, archiving, format checks.
Never redo its work by hand and never edit a count or date it computes; you own the judgment.

## 1. Collect

Run `"${CLAUDE_SKILL_DIR}/scripts/engram.py" collect [YYYY-MM-DD]` (default today). It prints:
- the day's runs: each task with status, deps and the worker's outcome;
- the floating-window sessions: owner messages, the ones that look like a correction flagged `!`,
  refused tool calls counted. A `!` is a hint: read the context before calling it a correction;
- bookkeeping: lessons to propose or to turn into a guardrail, rules that did not hold, pending
  and rejected proposals, stale topic notes, whether the weekly audit is due.

Condensed transcripts land in `engram/transcripts/<date>/`. For a detail, `grep -n` them and read
only the lines around the hit, never a whole transcript: they are long.

## 2. Recheck

For each MR or ticket the day mentions, read its current state through the existing MCP tools.
These states, not what the chats said, go into notes and handoff. A tool that fails: write
"not rechecked" and go on.

## 3. Record

- `engram/lessons.md`: what worked and what stalled (owner corrections, back-and-forth, refused
  tool calls, failed or abandoned tasks, silent workers, external actions without a grant).
  Keep a lesson only if a future session would not work it out alone. At most 5 new lessons.
  Same lesson in a new session: bump its `xN`, its last-seen date and its `src`; never a duplicate.
- Auto memory: owner decisions, corrections and preferences that matter beyond today, in its
  usual one-fact-per-file format. Update rather than duplicate; delete facts proven wrong.
- `engram/topics/<ticket-or-slug>.md`: one note per subject touched today; update, never rewrite.
  Close a note when its subject is done (`closed <date>`).
- A live state (pod in error, deployed config) goes stale: write it as "seen <date>, not
  rechecked", and never turn it into an action the owner did not ask for.
- No secret and no third party's personal data anywhere. Cite sources as `src: <sessionId>`.

## 4. Propose

Proposals change the coordinator's `CLAUDE.md`, this plugin or settings; append them to
`engram/proposals.md` as `pending`, linked to their lessons. Never apply one: the owner decides.
- Propose for the lessons the bookkeeping lists as ready, or for a single lesson that cost real
  damage (lost work, an external action without a grant).
- Listed as a guardrail candidate: the rule exists and is still broken, so propose a mechanical
  check (settings `deny`, a hook, a script step), not more prose.
- Listed as "did not hold": say so in the reply and propose a stronger form, never the same text.
- Drop any proposal that matches a pending or rejected one, whatever the wording. Only the owner
  rejects; a proposal with no answer stays pending.
- Removing a rule is a valid proposal.

Weekly audit, when the bookkeeping says DUE: run `engram.py audit`, then compare `CLAUDE.md` with
the lessons. Propose to remove or merge rules that are contradicted, duplicated or never needed
(a 0 in the tally is a hint, not proof). Journal it as an `audit` line.

## 5. Hand off and close

1. Rewrite `engram/handoff.md` whole, under 40 lines: every new session loads it.
2. Append one line to `engram/journal.md`.
3. Run `engram.py close [YYYY-MM-DD]`. It lists format errors: fix each and run it again until it
   passes. Then it archives old lessons and closed topics and deletes old transcripts itself.
4. Reply in 3–5 lines in the owner's language: lessons, proposals, what needs the owner.
