#!/usr/bin/env python3
"""Read-only HTTP load probe that emits reproducible SLO evidence.

This intentionally does not create projects or enqueue jobs. Run mutating editor,
export, and queue-pressure drills with isolated synthetic tenant fixtures.
"""
from __future__ import annotations

import argparse
import concurrent.futures
import json
import math
import os
import threading
import time
import urllib.parse
import urllib.error
import urllib.request
from collections import Counter
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


@dataclass(frozen=True)
class Sample:
    elapsed_ms: float
    status: int | None
    trace_id: str | None = None
    error: str | None = None


def percentile(values: list[float], quantile: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    index = max(0, math.ceil(quantile * len(ordered)) - 1)
    return round(ordered[index], 2)


def summarize(samples: list[Sample], elapsed_seconds: float, p95_budget_ms: float, error_budget: float) -> dict[str, Any]:
    latencies = [sample.elapsed_ms for sample in samples]
    # Count 4xx (including intentional 429 backpressure) as unsuccessful user
    # requests so the capacity report cannot label overload as an SLO pass.
    failures = [sample for sample in samples if sample.status is None or sample.status >= 400]
    error_rate = len(failures) / len(samples) if samples else 1.0
    p95 = percentile(latencies, 0.95)
    return {
        "requests": len(samples),
        "elapsed_seconds": round(elapsed_seconds, 3),
        "requests_per_second": round(len(samples) / elapsed_seconds, 2) if elapsed_seconds > 0 else 0.0,
        "latency_ms": {
            "p50": percentile(latencies, 0.50),
            "p95": p95,
            "p99": percentile(latencies, 0.99),
            "max": round(max(latencies), 2) if latencies else 0.0,
        },
        "http_status_counts": dict(sorted(Counter(str(s.status) for s in samples).items())),
        "error_count": len(failures),
        "error_rate": round(error_rate, 5),
        "error_traces": [
            {"status": sample.status, "trace_id": sample.trace_id, "error": sample.error}
            for sample in failures[:10]
        ],
        "budgets": {"p95_ms": p95_budget_ms, "error_rate": error_budget},
        "slo_status": "pass" if samples and p95 <= p95_budget_ms and error_rate <= error_budget else "blocked_or_fail",
    }


def _request(url: str, timeout: float, token: str | None) -> Sample:
    headers = {"Accept": "application/json", "User-Agent": "all-in-one-design-load-probe/1"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    request = urllib.request.Request(url, headers=headers, method="GET")
    started = time.perf_counter()
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read(64 * 1024)
            status = response.status
            trace = response.headers.get("X-Request-ID") or response.headers.get("Traceparent")
    except urllib.error.HTTPError as exc:
        raw = exc.read(64 * 1024)
        status = exc.code
        trace = exc.headers.get("X-Request-ID") or exc.headers.get("Traceparent")
    except Exception as exc:  # network and timeout are measured failures, not dropped samples
        return Sample((time.perf_counter() - started) * 1000, None, error=type(exc).__name__)
    if not trace:
        try:
            body = json.loads(raw.decode("utf-8"))
            trace = body.get("trace_id") if isinstance(body, dict) else None
        except (UnicodeDecodeError, json.JSONDecodeError):
            trace = None
    return Sample(
        (time.perf_counter() - started) * 1000,
        status,
        str(trace)[:128] if trace else None,
        f"http_{status}" if status >= 400 else None,
    )


def run_probe(base_url: str, paths: list[str], duration: float, concurrency: int, timeout: float,
              max_requests: int, token: str | None, p95_budget_ms: float, error_budget: float) -> dict[str, Any]:
    samples: list[Sample] = []
    lock = threading.Lock()
    stop = threading.Event()
    started = time.perf_counter()
    deadline = started + duration
    total_started = 0

    def worker(worker_id: int) -> None:
        nonlocal total_started
        index = worker_id
        while not stop.is_set() and time.perf_counter() < deadline:
            with lock:
                if total_started >= max_requests:
                    stop.set()
                    return
                total_started += 1
            path = paths[index % len(paths)]
            index += concurrency
            sample = _request(f"{base_url.rstrip('/')}/{path.lstrip('/')}", timeout, token)
            with lock:
                samples.append(sample)

    with concurrent.futures.ThreadPoolExecutor(max_workers=concurrency) as pool:
        futures = [pool.submit(worker, worker_id) for worker_id in range(concurrency)]
        for future in futures:
            future.result()
    elapsed = time.perf_counter() - started
    report = summarize(samples, elapsed, p95_budget_ms, error_budget)
    report.update({
        "schema_version": 1,
        "measured_at": datetime.now(timezone.utc).isoformat(),
        "base_url": base_url,
        "paths": paths,
        "concurrency": concurrency,
        "requested_duration_seconds": duration,
        "request_timeout_seconds": timeout,
        "max_requests": max_requests,
    })
    return report


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", default=os.getenv("LOAD_BASE_URL"), help="service root URL (or LOAD_BASE_URL)")
    parser.add_argument("--paths", default="/health/,/health/ready/", help="comma-separated read-only GET paths")
    parser.add_argument("--duration", type=float, default=30)
    parser.add_argument("--concurrency", type=int, default=5)
    parser.add_argument("--timeout", type=float, default=5)
    parser.add_argument("--max-requests", type=int, default=10000)
    parser.add_argument("--p95-budget-ms", type=float, default=500, help="provisional target; set from agreed SLO")
    parser.add_argument("--error-budget", type=float, default=0.01, help="provisional fraction; set from agreed SLO")
    parser.add_argument("--output", type=Path, default=Path("artifacts/load/latest.json"))
    args = parser.parse_args()
    if not args.base_url:
        parser.error("--base-url or LOAD_BASE_URL is required")
    parsed_url = urllib.parse.urlparse(args.base_url)
    if parsed_url.scheme not in {"http", "https"} or not parsed_url.netloc:
        parser.error("base URL must be an absolute http(s) URL")
    paths = [p.strip() for p in args.paths.split(",") if p.strip()]
    if not paths:
        parser.error("at least one read-only path is required")
    if args.duration <= 0 or args.timeout <= 0 or not 1 <= args.concurrency <= 500:
        parser.error("duration/timeout must be positive and concurrency must be 1..500")
    if args.max_requests < 1 or not 0 <= args.error_budget <= 1 or args.p95_budget_ms <= 0:
        parser.error("invalid request cap or SLO budget")

    token = os.getenv("LOAD_BEARER_TOKEN")
    report = run_probe(
        args.base_url, paths, args.duration,
        args.concurrency, args.timeout, args.max_requests, token, args.p95_budget_ms, args.error_budget,
    )
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, indent=2))
    return 0 if report["slo_status"] == "pass" else 1


if __name__ == "__main__":
    raise SystemExit(main())
