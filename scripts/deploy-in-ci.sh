#!/usr/bin/env bash
# Deploys every business from GitHub Actions, for .github/workflows/deploy.yml.
#
# Anyone can read a public repository's logs, and Wrangler prints names, settings and account
# IDs. So its output is kept out of the log, except for Cloudflare's error codes.
set -euo pipefail

if [[ "${GITHUB_ACTIONS:-}" != true ]]; then
  # It would replace your businesses.json, and then delete it.
  echo "This is only for GitHub Actions. Use: npm run deploy" >&2
  exit 1
fi

if [[ -z "${BUSINESSES_JSON:-}" || -z "${CLOUDFLARE_API_TOKEN:-}" ]]; then
  echo "::error::Nothing was deployed: BUSINESSES_JSON or CLOUDFLARE_API_TOKEN isn't set. See 'Deploy automatically' in docs/setup.md"
  exit 1
fi
# Wrangler takes an empty one as a real one.
[[ -n "${CLOUDFLARE_ACCOUNT_ID:-}" ]] || unset CLOUDFLARE_ACCOUNT_ID

cd "$(dirname "$0")/.."
printf '%s' "$BUSINESSES_JSON" > businesses.json
unset BUSINESSES_JSON
log=$(mktemp)
# Wrangler keeps its own log too.
export WRANGLER_LOG_PATH="$log.wrangler" WRANGLER_SEND_METRICS=false
trap 'rm -rf businesses.json workers/*/wrangler.*.jsonc "$log" "$log.wrangler"' EXIT

# An old copy of businesses.json must not let someone back in, so this leaves roles alone.
if npm run deploy -- --keep-roles > "$log" 2>&1; then
  echo "Deployed every business."
else
  codes=$(grep -oE 'code: [0-9]+' "$log" | sort -u | paste -sd ',' - || true)
  echo "::error::Some of it wasn't deployed (${codes:-no error code}). Run 'npm run deploy' on your own computer to see why"
  exit 1
fi
