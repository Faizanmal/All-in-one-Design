# Local stack smoke checks (Windows PowerShell).
# Usage (from repo root):
#   powershell -ExecutionPolicy Bypass -File scripts/smoke-local.ps1
# Optional: -SkipDocker  (API/unit smoke only)
# Optional: -SkipFrontend

param(
  [switch]$SkipDocker,
  [switch]$SkipFrontend
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

Write-Host "==> Repo root: $Root"

if (-not (Test-Path ".env")) {
  Copy-Item ".env.example" ".env"
  Write-Host "==> Created .env from .env.example (set SECRET_KEY + at least one AI key for generation)"
}

function Invoke-Checked($Label, $ScriptBlock) {
  Write-Host "`n==> $Label"
  & $ScriptBlock
  if ($LASTEXITCODE -ne 0 -and $null -ne $LASTEXITCODE) {
    throw "$Label failed with exit $LASTEXITCODE"
  }
}

if (-not $SkipFrontend) {
  Invoke-Checked "frontend npm test" {
    Push-Location frontend
    npm test
    Pop-Location
  }
  Invoke-Checked "frontend eslint" {
    Push-Location frontend
    npx eslint src --quiet
    Pop-Location
  }
}

Invoke-Checked "backend manage.py check" {
  Push-Location backend
  $env:TESTING = "True"
  python manage.py check
  Pop-Location
}

Invoke-Checked "backend local reproducibility pytest" {
  Push-Location backend
  $env:TESTING = "True"
  python -m pytest ai_services/test_local_reproducibility.py -q --tb=short
  Pop-Location
}

Invoke-Checked "core editor loop vitest file" {
  Push-Location frontend
  npx vitest run src/__tests__/e2e/core-editor-loop.test.tsx
  Pop-Location
}

if (-not $SkipDocker) {
  Write-Host "`n==> Docker compose health (dev stack)"
  docker compose -f docker-compose.dev.yml ps 2>$null
  $up = docker compose -f docker-compose.dev.yml ps --status running -q 2>$null
  if (-not $up) {
    Write-Host "Stack not running. Starting (this may take several minutes)..."
    docker compose -f docker-compose.dev.yml up --build -d
  }
  $deadline = (Get-Date).AddMinutes(5)
  do {
    try {
      $health = Invoke-WebRequest -Uri "http://localhost:8000/health/" -UseBasicParsing -TimeoutSec 5
      if ($health.StatusCode -eq 200) {
        Write-Host "Backend health OK: $($health.Content)"
        break
      }
    } catch {
      Start-Sleep -Seconds 5
    }
  } while ((Get-Date) -lt $deadline)

  try {
    $front = Invoke-WebRequest -Uri "http://localhost:3000/" -UseBasicParsing -TimeoutSec 10
    Write-Host "Frontend HTTP $($front.StatusCode)"
  } catch {
    Write-Host "WARNING: frontend not reachable yet: $_"
  }
}

Write-Host "`nSMOKE_OK"
