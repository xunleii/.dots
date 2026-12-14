#!/usr/bin/env python3
"""Collect one day of coordinator work for the daily retro.

Usage: collect_day.py [--root DIR] [YYYY-MM-DD]
  --root  coordinator folder holding retro/ (default: current directory)
  date    day to collect, local time (default: today)

Stdout:
  1. Orca orchestration runs touched that day: each task with status, deps and the worker's outcome.
  2. Floating-window sessions of that day: the owner's own messages (agent mail is counted, not shown).
Side effect: writes each session's condensed transcript (user and assistant text, no tool output) to
<root>/retro/transcripts/<date>/<sessionId>.md, for grep instead of full reads.
Exit: 0 ok, 1 Orca CLI unusable. A failing search or unreadable session is reported inline, not fatal.
"""
import argparse
import datetime as dt
import json
import os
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
    cursor, found = None, 0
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
                print(f"- [{t['status']}] {t['task_title']} ({t['id']}; deps {t.get('deps') or '[]'})"
                      + (f"\n  result: {outcome}" if outcome else ""))
            print()
        oldest = min((local_day(r.get("updated_at")) or day for r in runs), default=day)
        cursor = page.get("nextCursor")
        if not runs or not cursor or oldest < day - RUN_LOOKBACK:
            break
    if not found:
        print("(none)\n")


def message_text(content):
    if isinstance(content, str):
        return content
    return "\n".join(c.get("text", "") for c in content or [] if isinstance(c, dict) and c.get("type") == "text")


def is_agent_text(text):
    """Orca agent mail and skill injections arrive as user turns; they are not the owner."""
    return text.startswith("────") or text.startswith("Base directory for this skill")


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
    outdir = root / "retro" / "transcripts" / day.isoformat()
    outdir.mkdir(parents=True, exist_ok=True)
    for sid, hit in sorted(sessions.items(), key=lambda kv: kv[1].get("updatedAt", "")):
        path = (hit.get("source") or {}).get("filePath")
        blocks, owner_lines, agent_mail = [], [], 0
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
                text = message_text((entry.get("message") or {}).get("content")).strip()
                if not text or text.startswith("<"):  # tool results, hooks, system reminders
                    continue
                blocks.append(f"## {entry['type']} {entry.get('timestamp', '')}\n{text}\n")
                if entry["type"] == "user":
                    if is_agent_text(text):
                        agent_mail += 1
                    else:
                        owner_lines.append(" ".join(text.split())[:MESSAGE_CHARS])
        out = outdir / f"{sid}.md"
        out.write_text(f"# {hit.get('title', '')} (src: {sid})\n\n" + "\n".join(blocks), encoding="utf-8")
        print(f"## {hit.get('title', '')} (src: {sid}; {len(blocks)} messages, {agent_mail} agent mails; full text: {out})")
        for line in owner_lines:
            print(f"- owner: {line}")
        print()


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--root", type=Path, default=Path.cwd())
    ap.add_argument("date", nargs="?", type=dt.date.fromisoformat, default=dt.date.today())
    args = ap.parse_args()
    try:
        print_runs(args.date)
        print_sessions(args.date, args.root)
    except RuntimeError as e:
        print(f"collect_day: {e}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
