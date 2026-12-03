#!/usr/bin/env bash
set -euo pipefail

fail() {
  echo "::error::$1" >&2
  exit 1
}

account_id=${AWS_ACCOUNT_ID:-}
role_arn=${AWS_ROLE_TO_ASSUME:-}
if [[ ! $account_id =~ ^[0-9]{12}$ ]]; then
  fail 'AWS_ACCOUNT_ID must be the 12-digit target AWS account ID.'
fi
if [[ ! $role_arn =~ ^arn:aws[a-z-]*:iam::([0-9]{12}):role/[^[:space:]]+$ ]]; then
  fail 'AWS_ROLE_TO_ASSUME must contain an existing IAM OIDC role ARN; see docs/INFRASTRUCTURE_AND_OPERATIONS.md.'
fi
if [[ ${BASH_REMATCH[1]} != "$account_id" ]]; then
  fail 'AWS_ROLE_TO_ASSUME and AWS_ACCOUNT_ID must target the same AWS account.'
fi
production_url=${PRODUCTION_BASE_URL:-}
if [[ ! $production_url =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?$ ]]; then
  fail 'PRODUCTION_BASE_URL must be an HTTPS origin for the production readiness checks.'
fi

printf 'auth_mode=oidc\n' >> "${GITHUB_OUTPUT:?GitHub step output path is required}"
printf 'AWS OIDC deployment configuration found for account %s\n' "$account_id"
