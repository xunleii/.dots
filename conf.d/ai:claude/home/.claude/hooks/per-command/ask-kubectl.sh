#!/bin/sh
# PreToolUse(Bash): any command that calls kubectl needs the owner's explicit approval.
# Rule set by the owner on 2026-11-27: no kubectl unless asked for or validated.
cmd=$(jq -r '.tool_input.command // empty')
if printf '%s' "$cmd" | grep -Eq '(^|[^[:alnum:]_-])kubectl([^[:alnum:]_-]|$)'; then
  printf '%s\n' '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"ask","permissionDecisionReason":"kubectl : interdit sans validation explicite du owner (regle globale). Demande-lui avant, ou utilise les MCP Grafana / Elasticsearch."}}'
fi
exit 0
