"""Unit tests for the transcription language choice (pendência do 1º teste
real ponta a ponta: o Whisper detectou khmer com 28% num podcast em
português, e o alinhamento usava `en` fixo).

Regra decidida pelo usuário (2026-10-20): português por padrão, inglês em
segundo lugar e, se não for nenhum dos dois, o idioma detectado — desde que a
detecção seja confiável; detecção fraca volta para português. Um idioma
explícito (campo `language` do request ou env `WHISPER_LANGUAGE`) pula a
detecção.

whisperx e ffmpeg (subprocess.run) são mockados.
"""

import json
from unittest.mock import MagicMock

import pytest

from core import transcription
from core.transcription import (
    AUTO_DETECTED_MIN_PROBABILITY,
    DEFAULT_LANGUAGE,
    PREFERRED_LANGUAGE_MIN_PROBABILITY,
    WhisperTranscriber,
    choose_transcription_language,
)


class TestChooseTranscriptionLanguage:
    def test_portuguese_wins_when_its_probability_is_relevant(self):
        assert choose_transcription_language({"pt": 0.6, "en": 0.3}) == "pt"

    def test_portuguese_wins_over_english_even_when_english_is_higher(self):
        assert choose_transcription_language({"en": 0.7, "pt": 0.25}) == "pt"

    def test_english_is_the_second_choice(self):
        assert choose_transcription_language({"en": 0.8, "pt": 0.05}) == "en"

    def test_confident_detection_of_another_language_is_used(self):
        assert choose_transcription_language({"es": 0.9, "pt": 0.05, "en": 0.02}) == "es"

    def test_weak_detection_of_another_language_falls_back_to_portuguese(self):
        # Caso real: khmer com 28%.
        assert choose_transcription_language({"km": 0.28, "pt": 0.1, "en": 0.05}) == "pt"

    def test_empty_probabilities_fall_back_to_portuguese(self):
        assert choose_transcription_language({}) == DEFAULT_LANGUAGE == "pt"

    def test_thresholds_are_ordered_sensibly(self):
        assert 0 < PREFERRED_LANGUAGE_MIN_PROBABILITY < AUTO_DETECTED_MIN_PROBABILITY < 1


@pytest.fixture
def fake_whisperx(monkeypatch):
    fake = MagicMock()
    fake.load_audio.return_value = "audio-array"
    fake.load_align_model.side_effect = lambda language_code, device: (
        f"align-{language_code}",
        {"language": language_code},
    )
    fake.align.return_value = {"word_segments": [{"start": 0.5, "end": 1.0, "word": "oi"}]}
    monkeypatch.setattr(transcription, "whisperx", fake)
    return fake


@pytest.fixture(autouse=True)
def run_mock(monkeypatch):
    mock = MagicMock()
    monkeypatch.setattr(transcription.subprocess, "run", mock)
    return mock


@pytest.fixture(autouse=True)
def no_language_env(monkeypatch):
    monkeypatch.delenv("WHISPER_LANGUAGE", raising=False)


def _detected(probabilities: dict):
    ordered = sorted(probabilities.items(), key=lambda item: item[1], reverse=True)
    top_language, top_probability = ordered[0]
    return (top_language, top_probability, ordered)


def _transcriber(fake_whisperx, detected=None, **kwargs) -> WhisperTranscriber:
    t = WhisperTranscriber(**kwargs)
    t.load()
    t.model = MagicMock()
    t.model.transcribe.return_value = {"segments": [{"start": 0.0, "end": 1.0, "text": "oi"}]}
    if detected is not None:
        t.model.model.detect_language.return_value = _detected(detected)
    return t


class TestLanguageReachesWhisper:
    def test_warm_up_loads_the_portuguese_alignment_model(self, fake_whisperx):
        WhisperTranscriber().load()
        fake_whisperx.load_align_model.assert_called_once_with(language_code="pt", device="cuda")

    def test_detected_language_is_passed_to_transcribe_and_alignment(self, fake_whisperx, tmp_path):
        t = _transcriber(fake_whisperx, detected={"en": 0.9, "pt": 0.02})

        t.transcribe(tmp_path, tmp_path / "input.mp4")

        assert t.model.transcribe.call_args.kwargs["language"] == "en"
        align_args = fake_whisperx.align.call_args.args
        assert align_args[1] == "align-en"
        assert align_args[2] == {"language": "en"}

    def test_range_transcription_detects_on_the_range_audio(self, fake_whisperx, tmp_path):
        t = _transcriber(fake_whisperx, detected={"km": 0.28, "pt": 0.1})

        t.transcribe_range(tmp_path, tmp_path / "input.mp4", 10.0, 20.0)

        t.model.model.detect_language.assert_called_once()
        assert t.model.model.detect_language.call_args.kwargs["audio"] == "audio-array"
        assert t.model.transcribe.call_args.kwargs["language"] == "pt"
        assert fake_whisperx.align.call_args.args[1] == "align-pt"

    def test_explicit_language_argument_skips_detection(self, fake_whisperx, tmp_path):
        t = _transcriber(fake_whisperx, detected={"pt": 0.99})

        t.transcribe(tmp_path, tmp_path / "input.mp4", language="es")

        t.model.model.detect_language.assert_not_called()
        assert t.model.transcribe.call_args.kwargs["language"] == "es"

    def test_whisper_language_env_skips_detection(self, fake_whisperx, tmp_path, monkeypatch):
        monkeypatch.setenv("WHISPER_LANGUAGE", "en")
        t = _transcriber(fake_whisperx, detected={"pt": 0.99})

        t.transcribe_range(tmp_path, tmp_path / "input.mp4", 0.0, 5.0)

        t.model.model.detect_language.assert_not_called()
        assert t.model.transcribe.call_args.kwargs["language"] == "en"

    def test_request_language_wins_over_env(self, fake_whisperx, tmp_path, monkeypatch):
        monkeypatch.setenv("WHISPER_LANGUAGE", "en")
        t = _transcriber(fake_whisperx)

        t.transcribe(tmp_path, tmp_path / "input.mp4", language="pt")

        assert t.model.transcribe.call_args.kwargs["language"] == "pt"

    def test_detection_failure_falls_back_to_portuguese(self, fake_whisperx, tmp_path):
        t = _transcriber(fake_whisperx)
        t.model.model.detect_language.side_effect = RuntimeError("boom")

        t.transcribe(tmp_path, tmp_path / "input.mp4")

        assert t.model.transcribe.call_args.kwargs["language"] == "pt"


class TestAlignmentModelCache:
    def test_other_languages_are_loaded_lazily_and_only_once(self, fake_whisperx, tmp_path):
        t = _transcriber(fake_whisperx)

        t.transcribe(tmp_path, tmp_path / "a.mp4", language="en")
        t.transcribe(tmp_path, tmp_path / "b.mp4", language="en")
        t.transcribe(tmp_path, tmp_path / "c.mp4", language="pt")

        loaded = [c.kwargs["language_code"] for c in fake_whisperx.load_align_model.call_args_list]
        assert loaded == ["pt", "en"]

    def test_language_without_alignment_model_uses_segment_timings(self, fake_whisperx, tmp_path):
        def _load(language_code, device):
            if language_code == "km":
                raise ValueError("No default align-model for language: km")
            return (f"align-{language_code}", {"language": language_code})

        fake_whisperx.load_align_model.side_effect = _load
        t = _transcriber(fake_whisperx)
        t.model.transcribe.return_value = {
            "segments": [
                {"start": 10.0, "end": 12.0, "text": " sous dey "},
                {"start": 14.0, "end": 15.0, "text": "ok"},
            ]
        }

        words = json.loads(t.transcribe(tmp_path, tmp_path / "input.mp4", language="km"))

        fake_whisperx.align.assert_not_called()
        assert words == [
            {"start": 10.0, "end": 11.0, "word": "sous"},
            {"start": 11.0, "end": 12.0, "word": "dey"},
            {"start": 14.0, "end": 15.0, "word": "ok"},
        ]

    def test_missing_alignment_model_is_not_retried_every_call(self, fake_whisperx, tmp_path):
        fake_whisperx.load_align_model.side_effect = lambda language_code, device: (
            (_ for _ in ()).throw(ValueError("no model"))
            if language_code == "km"
            else (f"align-{language_code}", {})
        )
        t = _transcriber(fake_whisperx)

        t.transcribe(tmp_path, tmp_path / "a.mp4", language="km")
        t.transcribe(tmp_path, tmp_path / "b.mp4", language="km")

        loaded = [c.kwargs["language_code"] for c in fake_whisperx.load_align_model.call_args_list]
        assert loaded.count("km") == 1

    def test_range_without_alignment_model_keeps_absolute_times(self, fake_whisperx, tmp_path):
        fake_whisperx.load_align_model.side_effect = lambda language_code, device: (
            (_ for _ in ()).throw(ValueError("no model"))
            if language_code == "km"
            else (f"align-{language_code}", {})
        )
        t = _transcriber(fake_whisperx)
        t.model.transcribe.return_value = {"segments": [{"start": 1.0, "end": 2.0, "text": "ok"}]}

        words = json.loads(
            t.transcribe_range(tmp_path, tmp_path / "input.mp4", 100.0, 110.0, language="km")
        )

        assert words == [{"start": 101.0, "end": 102.0, "word": "ok"}]
