#!/usr/bin/env bash
# Called by an explicit staging or production workflow dispatch after all gates pass.
set -euo pipefail
for name in DEPLOY_HOST DEPLOY_USER DEPLOY_PATH DEPLOY_SSH_KEY DEPLOY_KNOWN_HOSTS GITHUB_SHA DEPLOY_ENVIRONMENT; do
  [[ -n "${!name:-}" ]] || { echo "Missing deployment configuration: $name" >&2; exit 1; }
done
[[ "$DEPLOY_HOST" =~ ^[a-zA-Z0-9][a-zA-Z0-9.-]*$ ]] || { echo 'Invalid deployment host' >&2; exit 1; }
[[ "$DEPLOY_USER" =~ ^[a-zA-Z_][a-zA-Z0-9_-]*$ ]] || { echo 'Invalid deployment user' >&2; exit 1; }
[[ "$DEPLOY_PATH" = /* ]] || { echo 'DEPLOY_PATH must be absolute' >&2; exit 1; }
[[ "$GITHUB_SHA" =~ ^[0-9a-f]{40}$ ]] || { echo 'Invalid release commit' >&2; exit 1; }
[[ "$DEPLOY_ENVIRONMENT" == staging || "$DEPLOY_ENVIRONMENT" == production ]] || { echo 'DEPLOY_ENVIRONMENT must be staging or production' >&2; exit 1; }
DEPLOY_FORCE_ROLLBACK="${DEPLOY_FORCE_ROLLBACK:-false}"
[[ "$DEPLOY_FORCE_ROLLBACK" == true || "$DEPLOY_FORCE_ROLLBACK" == false ]] || { echo 'DEPLOY_FORCE_ROLLBACK must be true or false' >&2; exit 1; }
if [[ "$DEPLOY_FORCE_ROLLBACK" == true && "$DEPLOY_ENVIRONMENT" != staging ]]; then
  echo 'Forced rollback drills are staging-only' >&2
  exit 1
fi

credentials_dir="$(mktemp -d)"
trap 'rm -rf -- "$credentials_dir"' EXIT
chmod 700 "$credentials_dir"
printf '%s\n' "$DEPLOY_SSH_KEY" > "$credentials_dir/key"
printf '%s\n' "$DEPLOY_KNOWN_HOSTS" > "$credentials_dir/known_hosts"
chmod 600 "$credentials_dir/key" "$credentials_dir/known_hosts"

printf -v remote_command 'bash scripts/remote-release-deploy.sh %q %q %q %q' \
  "$DEPLOY_PATH" "$GITHUB_SHA" "$DEPLOY_ENVIRONMENT" "$DEPLOY_FORCE_ROLLBACK"
ssh -i "$credentials_dir/key" -o BatchMode=yes -o StrictHostKeyChecking=yes \
  -o "UserKnownHostsFile=$credentials_dir/known_hosts" \
  "$DEPLOY_USER@$DEPLOY_HOST" "$remote_command"
