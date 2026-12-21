#!/usr/bin/env bash
# Local stack smoke checks (macOS/Linux).
# Usage (from repo root):
#   bash scripts/smoke-local.sh
#   bash scripts/smoke-local.sh --skip-docker
#   bash scripts/smoke-local.sh --skip-frontend

set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

SKIP_DOCKER=0
SKIP_FRONTEND=0
for arg in "$@"; do
  case "$arg" in
    --skip-docker) SKIP_DOCKER=1 ;;
    --skip-frontend) SKIP_FRONTEND=1 ;;
  esac
done

echo "==> Repo root: $ROOT"

if [[ ! -f .env ]]; then
  cp .env.example .env
  echo "==> Created .env from .env.example (set SECRET_KEY + at least one AI key for generation)"
fi

if [[ "$SKIP_FRONTEND" -eq 0 ]]; then
  echo "==> frontend npm test"
  (cd frontend && npm test)
  echo "==> frontend eslint"
  (cd frontend && npx eslint src --quiet)
fi

echo "==> backend manage.py check"
(cd backend && TESTING=True python manage.py check)

echo "==> backend local reproducibility pytest"
(cd backend && TESTING=True python -m pytest ai_services/test_local_reproducibility.py -q --tb=short)

echo "==> core editor loop vitest"
(cd frontend && npx vitest run src/__tests__/e2e/core-editor-loop.test.tsx)

if [[ "$SKIP_DOCKER" -eq 0 ]]; then
  echo "==> Docker compose health"
  if ! docker compose -f docker-compose.dev.yml ps --status running -q | grep -q .; then
    echo "Stack not running. Starting..."
    docker compose -f docker-compose.dev.yml up --build -d
  fi
  for _ in $(seq 1 60); do
    if curl -fsS "http://localhost:8000/health/" >/dev/null; then
      echo "Backend health OK"
      break
    fi
    sleep 5
  done
  curl -fsS -o /dev/null -w "Frontend HTTP %{http_code}\n" "http://localhost:3000/" || echo "WARNING: frontend not reachable yet"
fi

echo "SMOKE_OK"
