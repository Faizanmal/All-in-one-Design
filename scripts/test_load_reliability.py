"""Behavior checks for load report aggregation and threshold decisions."""
import unittest
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from scripts.load_reliability import Sample, percentile, summarize


class LoadReportTests(unittest.TestCase):
    def test_percentiles_use_nearest_rank_and_empty_is_defined(self):
        self.assertEqual(percentile([3, 1, 2, 4], 0.5), 2)
        self.assertEqual(percentile([], 0.95), 0)

    def test_slo_pass_uses_real_statuses_latency_and_zero_loss(self):
        report = summarize(
            [Sample(40, 200, "r1"), Sample(80, 200, "r2"), Sample(100, 204, "r3")],
            2, 120, 0.01,
        )
        self.assertEqual(report["slo_status"], "pass")
        self.assertEqual(report["requests"], 3)
        self.assertEqual(report["error_rate"], 0)
        self.assertEqual(report["latency_ms"]["p95"], 100)

    def test_timeout_and_server_errors_block_and_retain_trace_evidence(self):
        report = summarize(
            [Sample(600, None, error="TimeoutError"), Sample(700, 503, "trace-503", "http_503")],
            1, 500, 0.01,
        )
        self.assertEqual(report["slo_status"], "blocked_or_fail")
        self.assertEqual(report["error_count"], 2)
        self.assertEqual(report["error_traces"][1]["trace_id"], "trace-503")

    def test_queue_backpressure_429_is_reported_as_capacity_error(self):
        report = summarize([Sample(120, 429, "trace-queue-full", "http_429")], 1, 500, 0.01)
        self.assertEqual(report["slo_status"], "blocked_or_fail")
        self.assertEqual(report["error_rate"], 1)
        self.assertEqual(report["error_traces"][0]["trace_id"], "trace-queue-full")

    def test_no_samples_is_blocked_instead_of_empty_pass(self):
        report = summarize([], 0, 500, 0.01)
        self.assertEqual(report["slo_status"], "blocked_or_fail")
        self.assertEqual(report["error_rate"], 1)


if __name__ == "__main__":
    unittest.main()
