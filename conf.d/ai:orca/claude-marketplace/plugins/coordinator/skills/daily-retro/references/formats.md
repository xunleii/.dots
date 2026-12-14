# Retro file formats

## retro/lessons.md

One line per lesson, newest first:
```
- <YYYY-MM-DD> | worked|stalled | <fact> → <rule> (src: <sessionId or task id>)
```
Known lesson seen again: append ` · seen xN` to its line.

## retro/topics/<ticket-or-slug>.md

```
<status: in progress | waiting on <who> | closed <YYYY-MM-DD>> (seen <date>)

## Context
## Decisions
## Dead ends
## Causes
## Links
## Next
```

## retro/proposals.md

```
## P-<YYYYMMDD>-<n> | pending
Why: <lesson, with src>
Change: <file> — <exact text to add, replace or remove>
```
The coordinator later sets the status to `applied <date>` or `rejected <date>`.

## retro/handoff.md

Under 40 lines, four sections:
```
# Handoff
## In progress      <subject> → <state> → <next action> → <topic note>
## Waiting on       <who>: <what>
## Tomorrow         3 points max
## Learned today    3 lessons max
```

## retro/journal.md

```
- <YYYY-MM-DD> | retro | <3 key points>
```
