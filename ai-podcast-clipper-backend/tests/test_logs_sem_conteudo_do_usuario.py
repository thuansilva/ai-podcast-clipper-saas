"""Integration test: the automatic pipeline does not log user content.

Runs `core.video_pipeline.run_video_processing_pipeline` in auto mode wired to
the real `GeminiMomentsProvider` (core/moments.py) -- only the Gemini HTTP
client, the WhisperX transcriber, S3/download and the per-clip GPU work are
replaced by doubles. Everything the pipeline and the provider print or log
(stdout, stderr and the `logging` system) is captured and must not contain
the transcript or the titles/hooks/reasons the LLM derived from it. Clip
counts and other metrics are still allowed.
"""

import json
from pathlib import Path
from typing import Any, Dict
from unittest.mock import MagicMock

import pytest

from core import video_pipeline
from core.moments import GeminiMomentsProvider
from core.schemas import ProcessVideoRequest
from core.transcription import WhisperTranscriber
from tests.storage_fakes import FakeObjectStorage

TRANSCRIPT_WORDS = [
    {"start": float(i), "end": i + 0.8, "word": f"confidencial{i}"} for i in range(0, 90)
]

LLM_PAYLOAD = {
    "clips": [
        {
            "title": "Titulo-privado-A",
            "hook": "Hook-privado-A",
            "start": 10.0,
            "end": 40.0,
            "virality_score": 9,
            "reason": "Motivo-privado-A",
        },
        {
            "title": "Titulo-privado-B",
            "hook": "Hook-privado-B",
            "start": 50.0,
            "end": 80.0,
            "virality_score": 8,
            "reason": "Motivo-privado-B",
        },
    ]
}

SENSITIVE = [
    "confidencial",
    "Titulo-privado-A",
    "Hook-privado-A",
    "Motivo-privado-A",
    "Titulo-privado-B",
    "Hook-privado-B",
    "Motivo-privado-B",
]


def _fake_process_clip(**kwargs: Any) -> Dict[str, Any]:
    return {
        "clip_index": kwargs["clip_index"],
        "s3_key": f"clips/test/clip_{kwargs['clip_index']}.mp4",
        "start": kwargs["start_time"],
        "end": kwargs["end_time"],
        "duration": kwargs["end_time"] - kwargs["start_time"],
        "preset": kwargs["preset"],
    }


@pytest.fixture
def gemini_client() -> MagicMock:
    response = MagicMock()
    response.text = json.dumps(LLM_PAYLOAD)
    client = MagicMock()
    client.models.generate_content.return_value = response
    return client


@pytest.fixture
def pipeline_doubles(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> MagicMock:
    process_clip = MagicMock(side_effect=_fake_process_clip)
    monkeypatch.setattr(
        video_pipeline, "resolve_input_video_path", MagicMock(return_value=tmp_path / "input.mp4")
    )
    monkeypatch.setattr(video_pipeline, "process_clip", process_clip)
    return process_clip


def test_auto_pipeline_with_gemini_provider_logs_no_transcript_or_llm_text(
    capsys, caplog, tmp_path: Path, gemini_client: MagicMock, pipeline_doubles: MagicMock
):
    caplog.set_level("DEBUG")
    transcriber = MagicMock(spec=WhisperTranscriber)
    transcriber.transcribe.return_value = json.dumps(TRANSCRIPT_WORDS)

    response = video_pipeline.run_video_processing_pipeline(
        request=ProcessVideoRequest(
            s3_key="uploads/user_1/8f14e45f-ceea-4e67-a1b2-3c4d5e6f7a8b/podcast.mp4",
            mode="auto",
        ),
        base_dir=tmp_path,
        transcriber=transcriber,
        storage=FakeObjectStorage(),
        moments_provider=GeminiMomentsProvider(gemini_client=gemini_client),
        clips_limit=5,
        asd_dir="/asd",
    )

    # Behavior unchanged: both LLM moments reach the per-clip step.
    gemini_client.models.generate_content.assert_called_once()
    assert pipeline_doubles.call_count == 2
    assert [c.kwargs["clip_item"].title for c in pipeline_doubles.call_args_list] == [
        "Titulo-privado-A",
        "Titulo-privado-B",
    ]
    assert response is not None

    captured = capsys.readouterr()
    output = captured.out + captured.err + caplog.text
    for sensitive in SENSITIVE:
        assert sensitive not in output, f"logged user content: {sensitive!r}"
    assert "2 moments" in captured.out
