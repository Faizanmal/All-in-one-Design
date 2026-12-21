"""
Logging filter that redacts common secret patterns from log records.
"""
from __future__ import annotations

import logging
import re

# API keys, JWTs, bearer tokens, connection passwords
_SECRET_PATTERNS = [
    re.compile(r'(?i)(api[_-]?key|secret|token|password|authorization|bearer)\s*[:=]\s*[\'\"]?[^\s\'\"]{8,}'),
    re.compile(r'sk-[A-Za-z0-9_\-]{10,}'),
    re.compile(r'sk_live_[A-Za-z0-9]+'),
    re.compile(r'sk_test_[A-Za-z0-9]+'),
    re.compile(r'gsk_[A-Za-z0-9]+'),
    re.compile(r'eyJ[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+'),  # JWT
    re.compile(r'aidt_[A-Za-z0-9_\-]{16,}'),
]


class SecretRedactionFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        try:
            msg = record.getMessage()
            redacted = msg
            for pat in _SECRET_PATTERNS:
                redacted = pat.sub('[REDACTED]', redacted)
            if redacted != msg:
                record.msg = redacted
                record.args = ()
        except Exception:
            pass
        return True
