#!/usr/bin/env bash
# Run a live check from the commit a site was deployed from (ops/deployed-version.mjs), so a
# test that is newer than the deploy doesn't fail it, while a broken public flow still does.
#
# Usage: ops/at-deployed.sh <commit or empty> <script> [args...]
#   e.g. ops/at-deployed.sh "$HOUSEHOLD" ops/check-verify.mjs
# With an empty commit (deployed version unknown), the check runs from this checkout.
# If the script didn't exist at the deployed commit, the check doesn't apply yet: it's skipped
# with a notice. Needs the full history (actions/checkout with fetch-depth: 0).
set -euo pipefail

commit="$1"; script="$2"; shift 2

if [ -z "$commit" ] || [ "$commit" = "$(git rev-parse HEAD)" ]; then
  exec node "$script" "$@"
fi

repo="$(pwd)"
dir="$(mktemp -d)/deployed"
git worktree add --detach --quiet "$dir" "$commit"
trap 'git -C "$repo" worktree remove --force "$dir" >/dev/null 2>&1 || true' EXIT

if [ ! -f "$dir/$script" ]; then
  echo "::notice::$script didn't exist at the deployed commit ${commit:0:7}, so it doesn't apply to the live site yet."
  exit 0
fi
echo "Running $script from the deployed commit ${commit:0:7}"
cd "$dir"
node "$script" "$@"
