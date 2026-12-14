# Engram file formats

`engram.py close` checks these formats; a line that does not match is reported with its number.

## engram/lessons.md

One line per lesson, newest first:
```
- L<n> | <first seen YYYY-MM-DD> | <last seen YYYY-MM-DD> | x<sessions> | worked|stalled | <fact> → <rule> (src: <id>[, <id>...])
```
- `L<n>`: next free number, never reused (archived lessons keep theirs).
- `x<sessions>`: number of distinct sessions (or tasks) where it showed up; one per session.
- Seen again: bump `xN`, set the last-seen date, add the new `src`. Do not move the line.
- `engram.py close` moves lessons unseen for 30 days to `engram/lessons-archive.md`.

## engram/topics/<ticket-or-slug>.md

```
<in progress | waiting on <who> | closed <YYYY-MM-DD>> (seen <YYYY-MM-DD>[, <what was rechecked>])

## Context
## Decisions
## Dead ends
## Causes
## Links
## Next
```
`engram.py close` moves notes closed for 14 days to `engram/topics/archive/`.

## engram/proposals.md

```
## P-<YYYYMMDD>-<n> | pending
Lessons: L<n>[, L<m>]
Why: <the lesson in one sentence>
Change: <file> — <exact text to add, replace or remove>
```
The owner decides; the coordinator then sets the status to `applied <YYYY-MM-DD>` or
`rejected <YYYY-MM-DD>: <owner's reason>`. Never delete an entry: rejected ones stop repeats,
applied ones let the engram see whether the rule held.

## engram/handoff.md

Under 40 lines, these four sections:
```
# Handoff
## In progress      <subject> → <state> → <next action> → <topic note>
## Waiting on       <who>: <what>
## Tomorrow         3 points max
## Learned today    3 lessons max
```

## engram/journal.md

```
- <YYYY-MM-DD> | engram|audit | <3 key points>
```
