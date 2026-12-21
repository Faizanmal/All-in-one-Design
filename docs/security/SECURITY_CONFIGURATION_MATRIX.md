# Security configuration matrix and CI checks

**Slice:** `05-security-configuration`  
**Feature flag:** `SECURITY_HEADERS_ENFORCE` (default `True`)  
**Prod-like settings module:** `backend.settings_prod`

---

## 1. Current-state finding (pre-fix)

| Control | Source examined | Gap |
| --- | --- | --- |
| Deploy check | `manage.py check --deploy` | Failed when OpenAI key missing (`EnhancedAIViewSet`/`EnhancedAIDesignService`); spectacular E001/W* flooded errors |
| HTTPS cookies | `backend/settings.py` | Secure cookies only with `FORCE_HTTPS` — DEBUG=False without FORCE_HTTPS left cookies insecure |
| Headers | `security_middleware.SecurityResponseMiddleware`, `middleware.SecurityHeadersMiddleware` | Present but no automated smoke test / flag |
| CI security-scan | `.github/workflows/ci.yml` | Trivy/safety/bandit used `exit-code: 0` / `\|\| true` — never failed CI |
| Secrets in examples | `.env.example`, compose files | Placeholders OK; no automated scan |
| Health detail | `backend/health.py` | Could expose `debug` + exception strings |
| Logging | `logging_config.py` | No secret redaction filter |

---

## 2. Configuration matrix

| Setting | Dev (`DEBUG=True`) | Prod / `settings_prod` | Notes |
| --- | --- | --- | --- |
| `DEBUG` | True | **False** | Required |
| `SECRET_KEY` | may use insecure default | **must** be env-injected | Raises if default when DEBUG=False |
| `FORCE_HTTPS` | False | **True** | Redirect + HSTS |
| `SESSION_COOKIE_SECURE` | False | **True** | Also True whenever `DEBUG=False` |
| `CSRF_COOKIE_SECURE` | False | **True** | Same |
| `CSRF_COOKIE_HTTPONLY` | True | True | New hardening |
| `SECURE_SSL_REDIRECT` | False | True (FORCE_HTTPS) | Health paths exempt |
| `SECURE_HSTS_SECONDS` | 0 | 31536000 | includeSubDomains + preload |
| `SECURE_CONTENT_TYPE_NOSNIFF` | True | True | |
| `X_FRAME_OPTIONS` | DENY | DENY | |
| `SECURE_REFERRER_POLICY` | strict-origin-when-cross-origin | same | |
| `SECURITY_HEADERS_ENFORCE` | True | True | Flag gates CSP middleware |
| API docs (`/api/schema`) | optional | **off** (`ENABLE_API_DOCS=False`) | |
| CORS | localhost + env | explicit HTTPS origins | |
| Trusted proxies | RFC1918 defaults | set `TRUSTED_PROXY_IPS` | See abuse limits slice |

---

## 3. Header smoke expectations

Every HTML/JSON response (via middleware):

| Header | Expected |
| --- | --- |
| `X-Content-Type-Options` | `nosniff` |
| `X-Frame-Options` | `DENY` |
| `Referrer-Policy` | `strict-origin-when-cross-origin` |
| `Content-Security-Policy` | present (`default-src` …) when enforce=True |
| `Strict-Transport-Security` | when request is HTTPS / FORCE_HTTPS edge |
| `Cache-Control` on `/api/*` JSON | `no-store` … |

---

## 4. CI checks

| Job / script | Fail condition |
| --- | --- |
| `python scripts/run_security_config_checks.py` | `check --deploy` fails; bandit `-ll` fails |
| `pytest tests/test_security_configuration.py` | Headers missing; live secret patterns; negative authz |
| Workflow `security-configuration` | Same as above (strict vs advisory vuln scanners) |

Advisory scanners (`pip-audit` / `safety` / Trivy) report findings; use `--strict-vuln` only after triage (no unverified CVE claims).

---

## 5. Secrets policy

- **Never** commit `.env`  
- `.env.example` / compose: placeholders only (`change-me…`, empty values)  
- Frontend: only `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_WS_URL`, public OAuth **client** IDs  
- Logs: `SecretRedactionFilter` strips common key/JWT patterns  
- Public health: no `debug` flag, no stack/exception strings, no raw keys  

---

## 6. Rollback

1. `SECURITY_HEADERS_ENFORCE=False` — disable CSP middleware path  
2. Revert to `FORCE_HTTPS=False` behind a TLS-terminating proxy if redirect loops  
3. Keep `DEBUG=False` + non-default `SECRET_KEY` always  

---

## 7. Editability / honesty

Security config does not alter `design_data`. AI/export failures remain honest (503/429); canvas create→edit→save→reopen→export unaffected.
