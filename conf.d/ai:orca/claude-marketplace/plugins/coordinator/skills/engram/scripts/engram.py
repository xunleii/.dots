#!/usr/bin/env python3
"""Deterministic side of the coordinator's engram: everything that is counting, dates or formats.

Usage: engram.py [--root DIR] collect [YYYY-MM-DD]   step 1: the day's material + bookkeeping
       engram.py [--root DIR] close   [YYYY-MM-DD]   step 5: validate files, age and archive, prune
       engram.py [--root DIR] audit                  weekly: rule tally over the kept transcripts
       engram.py selftest                            run the built-in checks
  --root  coordinator folder holding engram/ (default: current directory)
  date    day to work on, local time (default: today)

collect prints:
  1. Orca orchestration runs touched that day: each task with status, deps and the worker's outcome.
  2. Floating-window sessions of that day: the owner's messages, those matching a correction pattern
     flagged `!` (a hint for the model, not a verdict); tool calls the owner refused and agent mail
     are counted. Each
     session's condensed transcript goes to engram/transcripts/<date>/<sessionId>.md, for grep.
  3. Bookkeeping: lessons ready to propose (seen in >= PROPOSE_AT sessions), lessons to turn into a
     guardrail (>= GUARDRAIL_AT), applied proposals whose lesson came back (the rule did not hold),
     lessons about to be archived, pending and rejected proposals (never propose a rejected change
     again), topic notes not seen for STALE_TOPIC_DAYS, and whether the weekly audit is due.
audit counts, for each numbered rule of CLAUDE.md, the kept sessions whose text mentions one of
its `backtick` terms. A rule never mentioned is a pruning candidate for the owner, never a deletion;
a rule with no backtick term is "not measurable".
close checks every engram file against references/formats.md and prints each error with its line;
if there is none it archives lessons unseen for LESSON_TTL_DAYS (lessons-archive.md), topic notes
closed for TOPIC_ARCHIVE_DAYS (topics/archive/), and deletes transcripts older than TRANSCRIPT_DAYS.
Exit: 0 ok, 1 Orca CLI unusable (collect) or format errors (close; nothing archived or deleted).
"""
import argparse
import datetime as dt
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

ORCA = os.environ.get("ORCA_CLI_COMMAND") or "/Applications/Orca.app/Contents/Resources/bin/orca"
FLOATING_WORKSPACE = "global-floating-terminal"  # Orca's workspace id for floating-window sessions
# `orca search` needs a query: the union of a few very common words finds every session of the day.
SEARCH_WORDS = ["the", "le", "de", "a", "orca"]
RUN_LOOKBACK = dt.timedelta(days=14)  # runs are listed newest first; stop paging past this age
RESULT_CHARS = 300  # cap per task result line
MESSAGE_CHARS = 400  # cap per owner message line

PROPOSE_AT = 2  # a lesson becomes a proposal once seen in this many sessions (1 if it cost real damage)
GUARDRAIL_AT = 3  # seen this often despite a rule: propose a mechanical guardrail (hook, deny), not more prose
LESSON_TTL_DAYS = 30  # a lesson not seen again for this long is archived
STALE_TOPIC_DAYS = 7  # an open topic note not seen for this long is flagged
TOPIC_ARCHIVE_DAYS = 14  # a topic note closed for this long moves to topics/archive/
TRANSCRIPT_DAYS = 7  # condensed transcripts are rebuilt on demand; older ones are deleted
AUDIT_EVERY_DAYS = 7  # weekly audit of CLAUDE.md against the lessons
HANDOFF_MAX_LINES = 40
CORRECTION_MAX_CHARS = 500  # longer owner messages are briefs, not corrections
REFUSAL = ("doesn't want to proceed", "user said:", "rejected this tool")  # owner refused a tool call

# Owner corrections, French and English. Anchored at the start of the message or of a sentence, so
# "non-regression" or "nothing" do not match. A hint for the model, which still reads the context.
CORRECTION = re.compile(
    r"(?:^|[.!?\n]\s*)(?:non\b|nan\b|pas (?:ça|comme ça)|arr[êe]te|stop\b|en fait\b|plut[ôo]t\b|"
    r"je (?:t'ai|t’ai) (?:dit|demandé)|pourquoi tu|tu (?:as|n'as|n’as) (?:oublié|pas)|c'est faux|"
    r"ça (?:marche|fonctionne) pas|no\b|not (?:that|like that)|actually\b|instead\b|"
    r"i (?:said|told you)|why did you|that's wrong|wrong\b|don't\b)",
    re.IGNORECASE,
)

DATE = r"\d{4}-\d{2}-\d{2}"
LESSON = re.compile(rf"^- (L\d+) \| ({DATE}) \| ({DATE}) \| x(\d+) \| (worked|stalled) \| (.+ → .+) \(src: [^)]+\)$")
PROPOSAL = re.compile(rf"^## (P-\d{{8}}-\d+) \| (pending|applied ({DATE})|rejected {DATE}: .+)$")
PROPOSAL_LESSONS = re.compile(r"^Lessons: (L\d+(?:, L\d+)*)$")
TOPIC_STATUS = re.compile(rf"^(in progress|waiting on .+|closed ({DATE})) \(seen ({DATE})[^)]*\)")
JOURNAL = re.compile(rf"^- ({DATE}) \| (engram|audit) \| .+$")
RULE = re.compile(r"^(\d+[a-z]?)\. (.+)")
HANDOFF_SECTIONS = ["## In progress", "## Waiting on", "## Tomorrow", "## Learned today"]


# ---------------------------------------------------------------------------------------------
# Orca material


def orca(*args):
    try:
        out = subprocess.run([ORCA, *args, "--json"], capture_output=True, text=True, timeout=60)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise RuntimeError(f"orca {' '.join(args)}: {e}") from e
    if out.returncode != 0:
        raise RuntimeError(f"orca {' '.join(args)}: {out.stderr.strip()[:300]}")
    return json.loads(out.stdout).get("result", {})


def local_day(ts):
    """Local calendar day of an Orca UTC timestamp ('2026-12-14T11:24:00Z' or '2026-12-14 14:26:36')."""
    if not ts:
        return None
    t = dt.datetime.fromisoformat(ts.replace("Z", "+00:00").replace(" ", "T"))
    if t.tzinfo is None:
        t = t.replace(tzinfo=dt.timezone.utc)
    return t.astimezone().date()


def task_outcome(raw):
    """Worker reports are JSON: keep 'outcome: subject'. Anything else: first characters, one line."""
    try:
        r = json.loads(raw)
        return f"{r.get('outcome', '?')}: {r.get('subject', '')}"
    except (json.JSONDecodeError, TypeError, AttributeError):
        return " ".join((raw or "").split())[:RESULT_CHARS]


def print_runs(day):
    print(f"# Runs touched on {day}\n")
    cursor, found, stalled = None, 0, 0
    while True:
        page = orca("orchestration", "run-list", "--limit", "50", "--full", *(["--cursor", cursor] if cursor else []))
        runs = page.get("runs", [])
        for run in runs:
            tasks = orca("orchestration", "task-list", "--run", run["id"], "--full").get("tasks", [])
            todays = [t for t in tasks if day in (local_day(t.get("created_at")), local_day(t.get("completed_at")))]
            if not todays:
                continue
            found += 1
            print(f"## {run['objective']} ({run['id']})")
            for t in todays:
                outcome = task_outcome(t.get("result"))
                stalled += t["status"] not in ("completed", "done")
                print(f"- [{t['status']}] {t['task_title']} ({t['id']}; deps {t.get('deps') or '[]'})"
                      + (f"\n  result: {outcome}" if outcome else ""))
            print()
        oldest = min((local_day(r.get("updated_at")) or day for r in runs), default=day)
        cursor = page.get("nextCursor")
        if not runs or not cursor or oldest < day - RUN_LOOKBACK:
            break
    print("(none)\n" if not found else f"{found} run(s), {stalled} task(s) not completed.\n")


def message_text(content):
    if isinstance(content, str):
        return content
    return "\n".join(c.get("text", "") for c in content or [] if isinstance(c, dict) and c.get("type") == "text")


def is_agent_text(text):
    """Orca agent mail and skill injections arrive as user turns; they are not the owner."""
    return text.startswith("────") or text.startswith("Base directory for this skill")


def is_refusal(content):
    """A tool_result the owner refused (permission prompt answered no, or 'no, because ...')."""
    for c in content if isinstance(content, list) else []:
        if isinstance(c, dict) and c.get("type") == "tool_result" and c.get("is_error"):
            body = c.get("content")
            body = message_text(body) if not isinstance(body, str) else body
            if any(r in body for r in REFUSAL):
                return True
    return False


def print_sessions(day, root):
    print(f"# Floating-window sessions on {day}\n")
    since = dt.datetime.combine(day, dt.time.min).astimezone().isoformat()
    sessions = {}
    for word in SEARCH_WORDS:
        try:
            hits = orca("search", word, "--since", since, "--limit", "100", "--agent", "claude").get("hits", [])
        except RuntimeError as e:
            print(f"(search '{word}' failed: {e})")
            continue
        sessions.update({h["sessionId"]: h for h in hits
                         if (h.get("structuredSession") or {}).get("workspaceId") == FLOATING_WORKSPACE})
    if not sessions:
        print("(none)\n")
        return
    outdir = root / "engram" / "transcripts" / day.isoformat()
    outdir.mkdir(parents=True, exist_ok=True)
    for sid, hit in sorted(sessions.items(), key=lambda kv: kv[1].get("updatedAt", "")):
        path = (hit.get("source") or {}).get("filePath")
        blocks, owner_lines, agent_mail, refused = [], [], 0, 0
        if not path or not os.path.exists(path):
            print(f"## {hit.get('title', '')} (src: {sid}; transcript unreadable)\n")
            continue
        with open(path, encoding="utf-8") as f:
            for raw in f:
                try:
                    entry = json.loads(raw)
                except json.JSONDecodeError:
                    continue
                if entry.get("type") not in ("user", "assistant") or local_day(entry.get("timestamp")) != day:
                    continue
                content = (entry.get("message") or {}).get("content")
                refused += entry.get("type") == "user" and is_refusal(content)
                text = message_text(content).strip()
                if not text or text.startswith("<"):  # tool results, hooks, system reminders
                    continue
                blocks.append(f"## {entry['type']} {entry.get('timestamp', '')}\n{text}\n")
                if entry["type"] == "user":
                    if is_agent_text(text):
                        agent_mail += 1
                    else:
                        mark = "!" if len(text) <= CORRECTION_MAX_CHARS and CORRECTION.search(text) else "-"
                        owner_lines.append(f"{mark} owner: {' '.join(text.split())[:MESSAGE_CHARS]}")
        out = outdir / f"{sid}.md"
        out.write_text(f"# {hit.get('title', '')} (src: {sid})\n\n" + "\n".join(blocks), encoding="utf-8")
        flagged = sum(line.startswith("!") for line in owner_lines)
        print(f"## {hit.get('title', '')} (src: {sid}; {len(blocks)} messages, {agent_mail} agent mails, "
              f"{flagged} possible corrections, {refused} refused tool calls; full text: {out})")
        print("\n".join(owner_lines) + "\n")


# ---------------------------------------------------------------------------------------------
# Engram files


def read_lines(path):
    return path.read_text(encoding="utf-8").splitlines() if path.exists() else []


def lessons(engram):
    """[(line_no, line, match)] for every lesson line of lessons.md."""
    return [(i, l, LESSON.match(l)) for i, l in enumerate(read_lines(engram / "lessons.md"), 1) if l.startswith("- ")]


def proposals(engram):
    """[(id, status, body, lesson ids)] from proposals.md."""
    out, cur = [], None
    for line in read_lines(engram / "proposals.md"):
        m = PROPOSAL.match(line)
        if m:
            cur = [m.group(1), m.group(2), [], []]
            out.append(cur)
        elif cur and (lm := PROPOSAL_LESSONS.match(line)):
            cur[3] = lm.group(1).split(", ")
        elif cur and line.strip():
            cur[2].append(line.strip())
    return [(p, s, " ".join(b), lids) for p, s, b, lids in out]


def topic_notes(engram):
    """[(path, status_match or None)] for the open topic notes."""
    d = engram / "topics"
    return [(p, TOPIC_STATUS.match((read_lines(p) or [""])[0])) for p in sorted(d.glob("*.md"))] if d.exists() else []


def last_audit(engram):
    days = [m.group(1) for m in map(JOURNAL.match, read_lines(engram / "journal.md")) if m and " | audit | " in m.group(0)]
    return dt.date.fromisoformat(max(days)) if days else None


def print_bookkeeping(day, engram):
    print("# Bookkeeping\n")
    ls = [(m, l) for _, l, m in lessons(engram) if m]
    props = proposals(engram)
    proposed = {lid for _, s, _, lids in props if not s.startswith("rejected") for lid in lids}
    last_seen = {m.group(1): m.group(3) for m, _ in ls}
    ready = [l for m, l in ls if PROPOSE_AT <= int(m.group(4)) < GUARDRAIL_AT and m.group(1) not in proposed]
    guard = [l for m, l in ls if int(m.group(4)) >= GUARDRAIL_AT and m.group(5) == "stalled"]
    relapsed = [f"{p} (applied {s.split()[1]}): {lid} seen again {last_seen[lid]}"
                for p, s, _, lids in props if s.startswith("applied")
                for lid in lids if last_seen.get(lid, "") > s.split()[1]]
    expiring = [l for m, l in ls if (day - dt.date.fromisoformat(m.group(3))).days >= LESSON_TTL_DAYS - 3]
    stale = [p.name for p, m in topic_notes(engram)
             if m and not m.group(2) and (day - dt.date.fromisoformat(m.group(3))).days >= STALE_TOPIC_DAYS]
    audit = last_audit(engram)
    sections = [
        (f"Lessons seen in {PROPOSE_AT}+ sessions with no proposal yet: propose one", ready),
        (f"Stalled lessons seen {GUARDRAIL_AT}+ times: propose a guardrail (hook, deny, script), not prose", guard),
        ("Applied proposals whose lesson came back: the rule did not hold", relapsed),
        (f"Lessons archived in <= 3 days unless seen again (TTL {LESSON_TTL_DAYS} d)", expiring),
        ("Pending proposals (waiting for the owner)", [f"{p}: {b}" for p, s, b, _ in props if s == "pending"]),
        ("Rejected proposals: never propose these again", [f"{p} ({s}): {b}" for p, s, b, _ in props if s.startswith("rejected")]),
        (f"Open topic notes not seen for {STALE_TOPIC_DAYS}+ days: recheck or close", stale),
    ]
    for title, items in sections:
        print(f"## {title}")
        print("\n".join(f"- {i}" for i in items) if items else "(none)")
        print()
    due = audit is None or (day - audit).days >= AUDIT_EVERY_DAYS
    print(f"## Weekly audit: {'DUE' if due else 'not due'} (last: {audit or 'never'})\n")


def check_files(engram, day):
    """Format errors as 'file:line: problem'; empty when every file matches references/formats.md."""
    errors = []
    for i, line, m in lessons(engram):
        if not m:
            errors.append(f"lessons.md:{i}: not '- L<n> | <first> | <last> | xN | worked|stalled | <fact> → <rule> (src: <ids>)'")
        elif m.group(2) > m.group(3) or m.group(3) > day.isoformat():
            errors.append(f"lessons.md:{i}: first/last seen dates out of order or in the future")
    ids = [m.group(1) for _, _, m in lessons(engram) if m]
    archived = {m.group(1) for m in map(LESSON.match, read_lines(engram / "lessons-archive.md")) if m}
    if len(ids) != len(set(ids)):
        errors.append("lessons.md: duplicate lesson id")
    known = set(ids) | archived
    seen = set()
    for i, line in enumerate(read_lines(engram / "proposals.md"), 1):
        if line.startswith("## P-"):
            m = PROPOSAL.match(line)
            if not m:
                errors.append(f"proposals.md:{i}: not '## P-<YYYYMMDD>-<n> | pending|applied <date>|rejected <date>: <reason>'")
            elif m.group(1) in seen:
                errors.append(f"proposals.md:{i}: duplicate id {m.group(1)}")
            else:
                seen.add(m.group(1))
        elif (lm := PROPOSAL_LESSONS.match(line)) and not set(lm.group(1).split(", ")) <= known:
            errors.append(f"proposals.md:{i}: unknown lesson id in '{line}'")
    for p, m in topic_notes(engram):
        if not m:
            errors.append(f"topics/{p.name}:1: first line not '<in progress|waiting on <who>|closed <date>> (seen <date>)'")
    handoff = read_lines(engram / "handoff.md")
    if len(handoff) > HANDOFF_MAX_LINES:
        errors.append(f"handoff.md: {len(handoff)} lines, max {HANDOFF_MAX_LINES}")
    missing = [s for s in HANDOFF_SECTIONS if not any(l.startswith(s) for l in handoff)]
    if missing:
        errors.append(f"handoff.md: missing section(s) {', '.join(missing)}")
    for i, line in enumerate(read_lines(engram / "journal.md"), 1):
        if line.startswith("- ") and not JOURNAL.match(line):
            errors.append(f"journal.md:{i}: not '- <date> | engram|audit | <points>'")
    if not any(l.startswith(f"- {day.isoformat()} | ") for l in read_lines(engram / "journal.md")):
        errors.append(f"journal.md: no line for {day}")
    return errors


def close(day, engram):
    errors = check_files(engram, day)
    if errors:
        print("Format errors, fix them and run close again (nothing archived or deleted):")
        print("\n".join(f"- {e}" for e in errors))
        return 1
    done = []
    # Lessons not seen for LESSON_TTL_DAYS: out of the live file, kept in the archive.
    path, archive = engram / "lessons.md", engram / "lessons-archive.md"
    keep, old = [], []
    for line in read_lines(path):
        m = LESSON.match(line)
        (old if m and (day - dt.date.fromisoformat(m.group(3))).days >= LESSON_TTL_DAYS else keep).append(line)
    if old:
        path.write_text("\n".join(keep) + "\n", encoding="utf-8")
        head = read_lines(archive) or ["# Archived lessons", ""]
        archive.write_text("\n".join(head + old) + "\n", encoding="utf-8")
        done += [f"archived lesson: {l}" for l in old]
    # Topic notes closed for TOPIC_ARCHIVE_DAYS.
    for p, m in topic_notes(engram):
        if m.group(2) and (day - dt.date.fromisoformat(m.group(2))).days >= TOPIC_ARCHIVE_DAYS:
            (engram / "topics" / "archive").mkdir(exist_ok=True)
            shutil.move(p, engram / "topics" / "archive" / p.name)
            done.append(f"archived topic: {p.name}")
    # Transcripts older than TRANSCRIPT_DAYS.
    tdir = engram / "transcripts"
    for d in sorted(tdir.iterdir()) if tdir.exists() else []:
        try:
            age = (day - dt.date.fromisoformat(d.name)).days
        except ValueError:
            continue
        if age > TRANSCRIPT_DAYS:
            shutil.rmtree(d)
            done.append(f"deleted transcripts: {d.name}")
    print("\n".join(done) if done else "Files valid, nothing to archive or delete.")
    return 0


def audit(root):
    rules = []  # [number, text]; indented lines continue the rule above
    for line in read_lines(root / "CLAUDE.md"):
        if m := RULE.match(line):
            rules.append([m.group(1), m.group(2)])
        elif rules and line.startswith("   ") and line.strip():
            rules[-1][1] += " " + line.strip()
    texts = [p.read_text(encoding="utf-8").lower() for p in (root / "engram" / "transcripts").glob("*/*.md")]
    print(f"# Rule tally over {len(texts)} kept session(s) (pruning candidates for the owner, never deletions)\n")
    for num, text in rules:
        terms = [t.lower() for t in re.findall(r"`([^`]+)`", text)]
        hits = sum(any(t in x for t in terms) for x in texts) if terms else None
        print(f"- rule {num}: " + ("not measurable" if hits is None else f"{hits} session(s)") + f" — {text[:80]}")


# ---------------------------------------------------------------------------------------------


def selftest():
    import tempfile
    assert CORRECTION.search("non, pas comme ça")
    assert CORRECTION.search("Ok. En fait je préfère l'autre")
    assert CORRECTION.search("Actually, use the other one")
    assert not CORRECTION.search("nothing to add, lance la non-regression")
    assert task_outcome('{"outcome": "done", "subject": "x"}') == "done: x"
    assert LESSON.match("- L1 | 2026-12-01 | 2026-12-14 | x3 | stalled | a → b (src: s1, s2)")
    assert not LESSON.match("- 2026-12-14 | stalled | a → b (src: s1)")
    assert is_refusal([{"type": "tool_result", "is_error": True, "content": "The user doesn't want to proceed"}])
    assert not is_refusal([{"type": "tool_result", "content": "ok"}])
    with tempfile.TemporaryDirectory() as t:
        r = Path(t)
        (r / "topics").mkdir()
        (r / "transcripts" / "2026-11-01").mkdir(parents=True)
        (r / "lessons.md").write_text("# Lessons\n- L1 | 2026-11-01 | 2026-11-01 | x1 | worked | a → b (src: s)\n"
                                      "- L2 | 2026-12-01 | 2026-12-14 | x2 | stalled | c → d (src: s)\n")
        (r / "proposals.md").write_text("## P-20261201-1 | rejected 2026-12-02: too broad\nLessons: L1\nWhy: w\nChange: c\n"
                                        "## P-20261205-1 | applied 2026-12-05\nLessons: L2\nWhy: w\nChange: c\n")
        (r / "topics" / "old.md").write_text("closed 2026-11-20 (seen 2026-11-20)\n")
        (r / "handoff.md").write_text("# Handoff\n" + "\n".join(HANDOFF_SECTIONS) + "\n")
        (r / "journal.md").write_text("- 2026-12-14 | engram | ok\n")
        day = dt.date(2026, 12, 14)
        assert check_files(r, day) == [], check_files(r, day)
        import contextlib, io
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            print_bookkeeping(day, r)
        assert "P-20261205-1 (applied 2026-12-05): L2 seen again 2026-12-14" in buf.getvalue(), buf.getvalue()
        assert close(day, r) == 0
        assert "c → d" in (r / "lessons.md").read_text() and "a → b" not in (r / "lessons.md").read_text()
        assert "a → b" in (r / "lessons-archive.md").read_text()
        assert (r / "topics" / "archive" / "old.md").exists() and not (r / "transcripts" / "2026-11-01").exists()
        (r / "lessons.md").write_text("- 2026-12-14 | stalled | old format → x (src: s)\n")
        assert close(day, r) == 1
    print("selftest ok")


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--root", type=Path, default=Path.cwd())
    ap.add_argument("command", choices=["collect", "close", "audit", "selftest"])
    ap.add_argument("date", nargs="?", type=dt.date.fromisoformat, default=dt.date.today())
    args = ap.parse_args()
    engram = args.root / "engram"
    if args.command == "selftest":
        return selftest()
    if args.command == "audit":
        return audit(args.root)
    if args.command == "close":
        sys.exit(close(args.date, engram))
    try:
        print_runs(args.date)
        print_sessions(args.date, args.root)
    except RuntimeError as e:
        print(f"engram collect: {e}", file=sys.stderr)
        sys.exit(1)
    print_bookkeeping(args.date, engram)


if __name__ == "__main__":
    main()
