#!/usr/bin/env bash
# Prints a value-free summary of a saved Terraform plan: one line per resource that changes (symbol, address,
# actions) and the totals. Attribute values are never printed, so nothing reaches the public Actions log or a PR
# comment even if a value isn't marked sensitive.
#
# Usage: infra/scripts/plan-summary.sh <terraform -chdir directory> <saved plan file>
set -euo pipefail

chdir=$1
plan=$2

terraform -chdir="$chdir" show -json "$plan" | jq -r '
  def sym:
    if . == ["create"] then "+"
    elif . == ["delete"] then "-"
    elif . == ["update"] then "~"
    elif . == ["forget"] then "."
    elif . == ["delete", "create"] or . == ["create", "delete"] then "-/+"
    else join("/") end;
  [.resource_changes[]? | select(.change.actions != ["no-op"] and .change.actions != ["read"])] as $c
  | if ($c | length) == 0 then "No changes."
    else
      ($c[] | "\(.change.actions | sym) \(.address) (\(.change.actions | join("/")))"),
      "Plan: \([$c[] | select(.change.actions | index("create"))] | length) to add, \([$c[] | select(.change.actions == ["update"])] | length) to change, \([$c[] | select(.change.actions | index("delete"))] | length) to destroy, \([$c[] | select(.change.actions == ["forget"])] | length) to forget."
    end'
