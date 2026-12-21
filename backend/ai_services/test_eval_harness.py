"""Behavioral regression gates for the keyless AI evaluation harness."""
import json
from pathlib import Path

import pytest

from .eval_harness import (
    CORPUS_PATH,
    PROMPT_VERSIONS_PATH,
    compare_scorecard,
    evaluate_corpus,
    load_corpus,
    main,
)


BASELINE_PATH = Path(__file__).parent / "fixtures" / "eval_baseline_v1.json"


def test_offline_corpus_runs_deterministically_without_provider_credentials():
    corpus, cases = load_corpus()
    first = evaluate_corpus()
    second = evaluate_corpus()
    assert corpus["version"] == "text-to-design-eval-v1"
    assert len(cases) == 20
    assert first["metrics"] == second["metrics"]
    assert first["prompt_hashes"] == second["prompt_hashes"]
    assert first["metrics"]["schema_valid_cases"] == 20
    assert first["metrics"]["editable_cases"] == 20
    assert first["metrics"]["overlap_count"] == 0
    assert first["metrics"]["provider_cost_usd"] == 0
    assert first["failures"] == []


def test_pinned_scorecard_baseline_passes_and_prompt_families_are_versioned():
    scorecard = evaluate_corpus()
    baseline = json.loads(BASELINE_PATH.read_text(encoding="utf-8"))
    prompts = json.loads(PROMPT_VERSIONS_PATH.read_text(encoding="utf-8"))
    assert not compare_scorecard(scorecard, baseline)
    assert scorecard["prompt_set_version"] == prompts["version"]
    assert set(scorecard["prompt_hashes"]) == {"logo", "marketing", "social", "ui"}
    assert all(prompt_ids for prompt_ids in prompts["prompts"].values())


@pytest.mark.parametrize("mutate,expected", [
    (lambda report: report.update(schema_version=999), "schema_version changed"),
    (lambda report: report["metrics"].update(schema_valid_cases=19), "Quality regression: schema_valid_cases"),
    (lambda report: report["metrics"].update(simulated_provider_call_units=100), "Cost proxy regression: simulated_provider_call_units"),
    (lambda report: report["metrics"].update(estimated_token_units=100000), "Cost proxy regression: estimated_token_units"),
    (lambda report: report["metrics"].update(editable_rate=0.99), "Quality regression: editable_rate"),
    (lambda report: report["metrics"].update(overlap_count=1), "Quality regression: overlap_count"),
    (lambda report: report["prompt_hashes"].update(ui=["changed"]), "Prompt content hash changed"),
    (lambda report: report["prompt_versions"].update(ui="ui-semantic-spec-v2"), "prompt_versions changed"),
])
def test_gate_rejects_schema_cost_quality_and_unversioned_prompt_regressions(mutate, expected):
    scorecard = evaluate_corpus()
    baseline = json.loads(BASELINE_PATH.read_text(encoding="utf-8"))
    mutate(scorecard)
    assert any(expected in error for error in compare_scorecard(scorecard, baseline))


def test_missing_and_corrupt_corpus_inputs_fail_with_actionable_errors(tmp_path):
    missing = tmp_path / "missing.json"
    with pytest.raises(ValueError, match="missing or corrupted"):
        load_corpus(missing)
    corrupt = tmp_path / "corrupt.json"
    corrupt.write_text("{broken", encoding="utf-8")
    with pytest.raises(ValueError, match="missing or corrupted"):
        load_corpus(corrupt)
    malformed = tmp_path / "malformed.json"
    malformed.write_text('{"cases": []}', encoding="utf-8")
    with pytest.raises(ValueError, match="non-empty cases array"):
        load_corpus(malformed)


def test_cli_exits_nonzero_and_emits_traceable_failure_on_quality_regression(tmp_path, capsys):
    baseline = json.loads(BASELINE_PATH.read_text(encoding="utf-8"))
    baseline["metrics"]["editable_rate"] = 1.01
    path = tmp_path / "regressed-baseline.json"
    path.write_text(json.dumps(baseline), encoding="utf-8")
    assert main(["--baseline", str(path)]) == 1
    output = json.loads(capsys.readouterr().out)
    assert output["gate"] == "FAIL"
    assert output["scorecard"]["evaluation_trace_id"].startswith("eval_")
    assert any("editable_rate" in error for error in output["errors"])
