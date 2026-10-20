"""WhisperX-based transcription, shared by the Modal pipeline and the local
dev runner.

Model size/device/compute type are parameterized (production uses
`large-v2`/`cuda`/`float16`; the local dev runner can point at a smaller
model via env vars to fit in less VRAM) but the loading/inference logic
itself is identical, to avoid drift between the two runners.
"""

import json
import os
import pathlib
import subprocess
import time

try:
    import whisperx
except ImportError:
    whisperx = None

# `RANGE_MARGIN_SECONDS` and `merge_time_ranges` used to be defined here.
# They moved to `core/time_ranges.py` so `core/youtube_downloader.py`'s
# manual-mode partial download can reuse the exact same merge logic instead
# of a parallel implementation (see that module's docstring). Re-exported
# here, unchanged, so every existing `from core.transcription import
# merge_time_ranges, RANGE_MARGIN_SECONDS` keeps working.
from core.time_ranges import RANGE_MARGIN_SECONDS, merge_time_ranges

__all__ = [
    "WhisperTranscriber",
    "RANGE_MARGIN_SECONDS",
    "merge_time_ranges",
    "choose_transcription_language",
    "DEFAULT_LANGUAGE",
]

# Transcription language rule (decided 2026-10-20, after the first real run
# detected Khmer at 28% on a Portuguese podcast): Portuguese first, English
# second, otherwise the detected language — but only when the detection is
# confident; a weak detection falls back to Portuguese. An explicit language
# (request field `language` or env `WHISPER_LANGUAGE`) skips detection.
DEFAULT_LANGUAGE = "pt"
SECONDARY_LANGUAGE = "en"
PREFERRED_LANGUAGE_MIN_PROBABILITY = 0.2
AUTO_DETECTED_MIN_PROBABILITY = 0.5


def choose_transcription_language(probabilities: dict[str, float]) -> str:
    """Pick the transcription language from Whisper's language probabilities."""
    for preferred in (DEFAULT_LANGUAGE, SECONDARY_LANGUAGE):
        if probabilities.get(preferred, 0.0) >= PREFERRED_LANGUAGE_MIN_PROBABILITY:
            return preferred
    if probabilities:
        top_language, top_probability = max(probabilities.items(), key=lambda item: item[1])
        if top_probability >= AUTO_DETECTED_MIN_PROBABILITY:
            return top_language
    return DEFAULT_LANGUAGE


def _words_from_segments(segments: list) -> list[dict]:
    """Fallback word timings when there is no alignment model for the
    language: each segment's duration is split evenly across its words."""
    words = []
    for segment in segments:
        tokens = str(segment.get("text") or "").split()
        if not tokens or segment.get("start") is None or segment.get("end") is None:
            continue
        start, end = float(segment["start"]), float(segment["end"])
        step = (end - start) / len(tokens)
        for index, token in enumerate(tokens):
            words.append({
                "start": start + index * step,
                "end": start + (index + 1) * step,
                "word": token,
            })
    return words


class WhisperTranscriber:
    """Loads WhisperX transcription + alignment models and transcribes clips."""

    def __init__(
        self,
        model_name: str = "large-v2",
        device: str = "cuda",
        compute_type: str = "float16",
        batch_size: int = 16,
        language: str | None = None,
    ):
        self.model_name = model_name
        self.device = device
        self.compute_type = compute_type
        self.batch_size = batch_size
        # Fixed language for every job (skips detection); `None` = choose per job.
        self.language = language or os.environ.get("WHISPER_LANGUAGE") or None
        self.model = None
        # language -> (alignment model, metadata), or None when the language
        # has no alignment model (remembered so it is not retried every job).
        self._alignment_models: dict[str, tuple | None] = {}

    def load(self) -> None:
        print("Loading WhisperX models...")
        self.model = whisperx.load_model(
            self.model_name, device=self.device, compute_type=self.compute_type
        )
        # Only the default language is warmed up; others load lazily on first
        # use and stay cached, so VRAM grows only with languages actually seen.
        self._alignment_for(DEFAULT_LANGUAGE)
        print("Transcription models loaded...")

    def _alignment_for(self, language: str) -> tuple | None:
        if language not in self._alignment_models:
            try:
                self._alignment_models[language] = whisperx.load_align_model(
                    language_code=language,
                    device=self.device,
                )
            except ValueError as error:
                print(f"No alignment model for '{language}' ({error}); using segment timings")
                self._alignment_models[language] = None
        return self._alignment_models[language]

    def _resolve_language(self, audio, language: str | None) -> str:
        explicit = language or self.language
        if explicit:
            return explicit
        try:
            _, _, all_probabilities = self.model.model.detect_language(audio=audio)
            probabilities = {code: float(prob) for code, prob in all_probabilities}
        except Exception as error:  # detection is best-effort, never fails the job
            print(f"Language detection failed ({error}); using '{DEFAULT_LANGUAGE}'")
            return DEFAULT_LANGUAGE
        chosen = choose_transcription_language(probabilities)
        top = sorted(probabilities.items(), key=lambda item: item[1], reverse=True)[:3]
        print(f"Language detection {top} -> transcribing as '{chosen}'")
        return chosen

    def _transcribe_words(self, audio, language: str | None) -> list[dict]:
        """Transcribe + word-align `audio`; returns `{start, end, word}` dicts
        relative to the start of `audio`."""
        chosen = self._resolve_language(audio, language)
        result = self.model.transcribe(audio, batch_size=self.batch_size, language=chosen)

        alignment = self._alignment_for(chosen)
        if alignment is None:
            return _words_from_segments(result["segments"])

        alignment_model, metadata = alignment
        result = whisperx.align(
            result["segments"],
            alignment_model,
            metadata,
            audio,
            device=self.device,
            return_char_alignments=False,
        )
        return [
            {"start": word["start"], "end": word["end"], "word": word["word"]}
            # whisperx omits start/end for tokens it could not align (e.g. numbers).
            for word in result.get("word_segments", [])
            if "start" in word and "end" in word
        ]

    def transcribe(
        self,
        base_dir: pathlib.Path,
        video_path: pathlib.Path,
        language: str | None = None,
    ) -> str:
        """Extract audio from `video_path`, transcribe and word-align it.

        `language` forces the transcription language; `None` chooses it from
        the audio (`choose_transcription_language`). Returns a JSON string
        with a list of `{start, end, word}` segments.
        """
        audio_path = base_dir / "audio.wav"
        extract_cmd = (
            f"ffmpeg -i {video_path} -vn -acodec pcm_s16le -ar 16000 -ac 1 {audio_path}"
        )
        subprocess.run(extract_cmd, shell=True, check=True, capture_output=True)

        print("Starting transcription with WhisperX...")
        start_time = time.time()

        audio = whisperx.load_audio(str(audio_path))
        segments = self._transcribe_words(audio, language)

        duration = time.time() - start_time
        print(f"Transcription and alignment took {duration:.2f} seconds")

        return json.dumps(segments)

    def transcribe_range(
        self,
        base_dir: pathlib.Path,
        video_path: pathlib.Path,
        start: float,
        end: float,
        language: str | None = None,
    ) -> str:
        """Transcribe only `[start, end]` (seconds) of `video_path`.

        Used by the manual mode so the GPU does not transcribe the whole
        video. Word times are shifted by `start`, so they stay absolute
        relative to the original video, same as `transcribe`. Without an
        explicit `language`, it is chosen from this range's own audio.
        """
        audio_path = base_dir / f"audio_{int(start * 1000)}_{int(end * 1000)}.wav"
        extract_cmd = [
            "ffmpeg", "-y",
            "-ss", str(start),
            "-i", str(video_path),
            "-t", str(end - start),
            "-vn", "-acodec", "pcm_s16le", "-ar", "16000", "-ac", "1",
            str(audio_path),
        ]
        subprocess.run(extract_cmd, shell=False, check=True, capture_output=True)

        audio = whisperx.load_audio(str(audio_path))
        segments = [
            {"start": word["start"] + start, "end": word["end"] + start, "word": word["word"]}
            for word in self._transcribe_words(audio, language)
        ]
        return json.dumps(segments)
