#!/usr/bin/env bash
set -euo pipefail
script_dir=$(cd "$(dirname "$0")" && pwd)
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT

check() {
  local expected=$1
  shift
  : > "$scratch/output"
  if env -i PATH="$PATH" GITHUB_OUTPUT="$scratch/output" "$@" bash "$script_dir/check-aws-deployment-config.sh" > "$scratch/log" 2>&1; then
    [[ $expected == oidc ]]
    [[ $(cat "$scratch/output") == "auth_mode=oidc" ]]
  else
    [[ $expected == failure ]]
    [[ ! -s "$scratch/output" ]]
    grep -q '^::error::' "$scratch/log"
  fi
  if grep -Eq 'fixture-access|fixture-secret|fixture-session' "$scratch/log" "$scratch/output"; then
    echo 'Credential fixture leaked into validator output' >&2
    exit 1
  fi
}

valid_config=(
  AWS_ACCOUNT_ID=772759382177
  AWS_ROLE_TO_ASSUME=arn:aws:iam::772759382177:role/example-deploy
  PRODUCTION_BASE_URL=https://app.example.com
)
check failure
check failure AWS_ACCOUNT_ID=772759382177
check failure "${valid_config[@]}" AWS_ROLE_TO_ASSUME=arn:aws:iam::000000000000:role/example-deploy
check failure "${valid_config[@]}" PRODUCTION_BASE_URL=https://app.example.com/a
check failure "${valid_config[@]}" PRODUCTION_BASE_URL=http://app.example.com
check oidc "${valid_config[@]}"
printf 'PASS AWS OIDC deployment configuration: 6 cases\n'
