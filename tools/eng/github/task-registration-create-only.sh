#!/usr/bin/env bash
# Git pre-push hook for one narrowly scoped registration branch creation.
set -euo pipefail

[[ "$#" -eq 2 && "$2" == "$INTAKE_CREATE_REMOTE" ]]
remote_ref_pattern='^refs/heads/agent/dot5-register-[a-z][a-z0-9]*(-[a-z0-9]+)*$'
[[ "$INTAKE_CREATE_REF" =~ $remote_ref_pattern ]]
[[ "$INTAKE_CREATE_COMMIT" =~ ^[0-9a-f]{40}$ ]]
read -r source_ref source_oid destination_ref previous_oid extra
[[ -n "$source_ref" && -z "$extra" ]]
[[ "$source_oid" == "$INTAKE_CREATE_COMMIT" && "$destination_ref" == "$INTAKE_CREATE_REF" ]]
[[ "$previous_oid" == 0000000000000000000000000000000000000000 ]]
# Only one Git protocol ref update may be sent by this invocation.
if IFS= read -r extra || [[ -n "${extra:-}" ]]; then
  exit 1
fi
