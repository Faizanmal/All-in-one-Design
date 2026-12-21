#!/usr/bin/env bash
# Runs on the deployment host after CI has passed every required release gate.
set -euo pipefail

if [[ $# -ne 4 ]]; then
  echo 'Usage: remote-release-deploy.sh DEPLOY_PATH RELEASE_SHA ENVIRONMENT FORCE_ROLLBACK' >&2
  exit 2
fi

deploy_path="$1"
release_sha="$2"
environment="$3"
force_rollback="$4"
[[ "$deploy_path" = /* ]] || { echo 'DEPLOY_PATH must be absolute' >&2; exit 2; }
[[ "$release_sha" =~ ^[0-9a-f]{40}$ ]] || { echo 'Invalid release commit' >&2; exit 2; }
[[ "$environment" == staging || "$environment" == production ]] || { echo 'Invalid deployment environment' >&2; exit 2; }
[[ "$force_rollback" == true || "$force_rollback" == false ]] || { echo 'Invalid rollback flag' >&2; exit 2; }
if [[ "$force_rollback" == true && "$environment" != staging ]]; then
  echo 'Forced rollback drills are staging-only' >&2
  exit 2
fi

cd -- "$deploy_path"
[[ -f .env ]] || { echo 'Configure .env on the deployment host first' >&2; exit 1; }
[[ -z "$(git status --porcelain --untracked-files=no)" ]] || {
  echo 'Deployment checkout has tracked changes; refusing to overwrite them' >&2
  exit 1
}

previous_sha="$(git rev-parse HEAD)"
if ! git cat-file -e "${release_sha}^{commit}" 2>/dev/null; then
  git fetch origin "$release_sha"
fi
git cat-file -e "${release_sha}^{commit}"
if [[ "$previous_sha" == "$release_sha" ]]; then
  echo "Release $release_sha is already checked out; refusing to call it a rollback drill." >&2
  exit 1
fi

echo "==> Creating pre-deploy database and media backup for $environment"
python3 scripts/backup.py --type full --compose-file docker-compose.yml

wait_until_ready() {
  local timeout_seconds="${DEPLOY_HEALTH_TIMEOUT_SECONDS:-120}"
  local deadline=$((SECONDS + timeout_seconds))
  while (( SECONDS < deadline )); do
    if docker compose exec -T backend curl -fsS http://localhost:8000/health/ready/ >/dev/null 2>&1 \
      && docker compose exec -T celery celery -A backend inspect ping --timeout=5 >/dev/null 2>&1; then
      return 0
    fi
    sleep 3
  done
  return 1
}

restore_previous_release() {
  echo "==> Restoring previous application release $previous_sha (database remains forward-migrated)"
  git checkout --detach "$previous_sha" || return 1
  bash scripts/deploy-gcp.sh || return 1
  wait_until_ready || {
    echo 'Previous release failed readiness checks after rollback.' >&2
    return 1
  }
  echo "ROLLBACK_HEALTHY_SHA=$previous_sha"
}

git checkout --detach "$release_sha"
if bash scripts/deploy-gcp.sh; then
  :
else
  deploy_status=$?
  echo "Candidate deploy failed for $release_sha; restoring $previous_sha" >&2
  restore_previous_release || exit 2
  exit "$deploy_status"
fi
if ! wait_until_ready; then
  echo "Candidate release $release_sha failed readiness checks; restoring $previous_sha" >&2
  restore_previous_release || exit 2
  exit 1
fi
echo "RELEASE_HEALTHY_SHA=$release_sha"

if [[ "$force_rollback" == true ]]; then
  echo '==> Performing requested staging rollback drill'
  if ! restore_previous_release; then
    echo 'Staging rollback drill failed to restore a healthy previous release.' >&2
    exit 2
  fi
  echo "STAGING_ROLLBACK_DRILL_OK previous_sha=$previous_sha database_backup=created"
fi
