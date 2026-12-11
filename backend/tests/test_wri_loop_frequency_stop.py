"""WRI fork tripwire (docs/OPS.md 'Runtime behaviour'): the loop warnings keep the
'Stop calling tools and produce your final answer now' text, and the per-tool frequency layer still warns and stops.

Upstream #8248 (25a744a99) made the frequency layer observe-only. With that, the research pattern of the LGI pipeline
(many distinct web_search calls with distinct results) never receives a stop signal and runs into the recursion limit
(the 14 Oct 2026 Suez failure mode). These tests fail if a sync brings that back or changes our text.
"""

from unittest.mock import MagicMock

from langchain_core.messages import AIMessage

from deerflow.agents.middlewares import loop_detection_middleware as ldm
from deerflow.agents.middlewares.loop_detection_middleware import LoopDetectionMiddleware
from deerflow.config.loop_detection_config import LoopDetectionConfig

NEED = "Stop calling tools and produce your final answer now"
# the instance values in config.yaml
OURS = dict(enabled=True, warn_threshold=3, hard_limit=5, window_size=20, max_tracked_threads=100, tool_freq_warn=30, tool_freq_hard_limit=50)


def _runtime(run_id="wri-run"):
    runtime = MagicMock()
    runtime.context = {"thread_id": "wri-thread", "run_id": run_id}
    return runtime


def _search(i):
    return {"messages": [AIMessage(content="", tool_calls=[{"name": "web_search", "id": f"s{i}", "args": {"query": f"q{i}"}}])]}


def test_both_warning_texts_are_ours():
    assert NEED in ldm._WARNING_MSG
    assert NEED in ldm._TOOL_FREQ_WARNING_MSG
    for msg in (ldm._WARNING_MSG, ldm._TOOL_FREQ_WARNING_MSG):
        assert "wrap up" not in msg and "present_files" not in msg and "write what you have collected" not in msg
    assert not hasattr(ldm, "_WRAP_UP_INSTRUCTIONS")


def test_distinct_calls_warn_at_tool_freq_warn_with_our_text():
    mw = LoopDetectionMiddleware.from_config(LoopDetectionConfig(**OURS))
    runtime = _runtime()
    for i in range(29):
        assert mw._apply(_search(i), runtime) is None
    assert not mw._pending_warnings.get(("wri-thread", "wri-run"))
    assert mw._apply(_search(29), runtime) is None  # the 30th call queues the warning, the call still runs
    queued = mw._pending_warnings[("wri-thread", "wri-run")]
    assert len(queued) == 1 and NEED in queued[0] and "web_search 30 times" in queued[0]


def test_distinct_calls_hard_stop_at_tool_freq_hard_limit():
    mw = LoopDetectionMiddleware.from_config(LoopDetectionConfig(**OURS))
    runtime = _runtime()
    for i in range(49):
        assert mw._apply(_search(i), runtime) is None
    result = mw._apply(_search(49), runtime)
    assert result is not None
    stripped = result["messages"][0]
    assert stripped.tool_calls == []
    assert "[FORCED STOP] Tool web_search called 50 times" in str(stripped.content)
    assert mw.consume_stop_reason("wri-run") == "loop_capped"


def test_release_policy_declares_warn_and_stop():
    mw = LoopDetectionMiddleware.from_config(LoopDetectionConfig(**OURS))
    assert mw.release_policy_parameters()["frequency_action"] == "warn_and_stop"
