"""probe_video job (spec docs/historico/superpowers/specs/2026-10-18-upload-direto-de-video-spec.md,
"Backend (Python)", item 1): measures the REAL duration of an uploaded video on
the server, reading it through a presigned GET URL with ffprobe (never trusting
the browser), so the app can bill the right number of credits.

Real ffprobe on tiny ffmpeg-generated files (tests/video_fixtures.py); the
presigned URL is replaced by a local path (FakeObjectStorage), which ffprobe
reads the same way.
"""

import math
import subprocess
from pathlib import Path
from unittest.mock import patch

import pytest
from pydantic import ValidationError

from core import job_handlers, video_probe, youtube_downloader
from core.backend_jobs import JobFailure
from core.schemas import ProbeVideoJobRequest, ProbeVideoRequest, ProbeVideoResponse
from tests.storage_fakes import FakeObjectStorage
from tests.video_fixtures import make_audio_only, make_garbage, make_video

UPLOAD_KEY = "uploads/user_2abcXYZ/3f2b8c1e-9a4d-4e6b-8f1a-2c3d4e5f6a7b/meu_podcast.mp4"
YOUTUBE_KEY = "youtube/3f2b8c1e-9a4d-4e6b-8f1a-2c3d4e5f6a7b/original.mp4"
INVALID_VIDEO_DETAIL = "O arquivo enviado não é um vídeo válido."
BOT_DETAIL = (
    "Não conseguimos baixar este vídeo do YouTube no momento. Se você tiver o arquivo "
    'do vídeo, envie pela aba "Enviar arquivo". Nenhum crédito foi cobrado.'
)


# --------------------------------------------------------------- schemas
class TestProbeVideoSchemas:
    def test_upload_key_is_accepted(self):
        request = ProbeVideoJobRequest(s3_key=UPLOAD_KEY, job_id="probe_file1234_run1")
        assert request.to_core_request() == ProbeVideoRequest(s3_key=UPLOAD_KEY)

    @pytest.mark.parametrize(
        "key",
        [
            YOUTUBE_KEY,  # only direct uploads are probed
            "clips/user_1/3f2b8c1e-9a4d-4e6b-8f1a-2c3d4e5f6a7b/clip_0.mp4",
            "uploads/user_1/3f2b8c1e-9a4d-4e6b-8f1a-2c3d4e5f6a7b/..",
            "uploads/user_1/not-a-uuid/file.mp4",
            "/etc/passwd",
            UPLOAD_KEY + "\n",
            "",
        ],
    )
    def test_anything_but_an_upload_key_is_rejected(self, key):
        with pytest.raises(ValidationError):
            ProbeVideoRequest(s3_key=key)

    def test_job_id_is_required_and_extra_fields_are_forbidden(self):
        with pytest.raises(ValidationError):
            ProbeVideoJobRequest(s3_key=UPLOAD_KEY)
        with pytest.raises(ValidationError):
            ProbeVideoJobRequest(s3_key=UPLOAD_KEY, job_id="probe_file1234_run1", url="http://x")


# --------------------------------------------------------------- ffprobe
class TestProbeVideoSource:
    def test_reads_duration_streams_and_size_of_a_real_video(self, tmp_path: Path):
        path = make_video(tmp_path / "v.mp4", seconds=2.0)

        info = video_probe.probe_video_source(str(path))

        assert math.isclose(info["duration"], 2.0, abs_tol=0.2)
        assert info["has_video"] is True
        assert info["has_audio"] is True
        assert (info["width"], info["height"]) == (64, 48)
        assert "mp4" in info["format_name"]

    def test_video_without_audio_is_valid_with_has_audio_false(self, tmp_path: Path):
        info = video_probe.probe_video_source(str(make_video(tmp_path / "v.mp4", with_audio=False)))
        assert info["has_video"] is True
        assert info["has_audio"] is False

    @pytest.mark.parametrize("maker", [make_audio_only, make_garbage], ids=["audio_only", "garbage"])
    def test_non_video_is_invalid(self, tmp_path: Path, maker):
        path = maker(tmp_path / "f.m4a")
        with pytest.raises(video_probe.InvalidVideoFileError):
            video_probe.probe_video_source(str(path))

    def test_missing_source_is_invalid(self, tmp_path: Path):
        with pytest.raises(video_probe.InvalidVideoFileError):
            video_probe.probe_video_source(str(tmp_path / "nope.mp4"))

    def test_error_never_carries_the_source_url(self, tmp_path: Path):
        secret_url = str(tmp_path / "X-Amz-Signature=supersecret.mp4")
        make_garbage(Path(secret_url))
        with pytest.raises(video_probe.InvalidVideoFileError) as excinfo:
            video_probe.probe_video_source(secret_url)
        assert "supersecret" not in str(excinfo.value)
        assert excinfo.value.__cause__ is None
        assert excinfo.value.__context__ is None or "supersecret" not in repr(excinfo.value.__context__)

    def test_uses_an_argument_list_and_a_60s_timeout(self, tmp_path: Path):
        path = make_video(tmp_path / "v.mp4")
        real_run = subprocess.run
        calls = []

        def spy(*args, **kwargs):
            calls.append((args, kwargs))
            return real_run(*args, **kwargs)

        with patch.object(video_probe.subprocess, "run", side_effect=spy):
            video_probe.probe_video_source(str(path))

        (args, kwargs) = calls[0]
        assert isinstance(args[0], list) and args[0][0] == "ffprobe"
        assert kwargs.get("shell", False) is False
        assert kwargs["timeout"] == video_probe.PROBE_TIMEOUT_SECONDS == 60

    def test_timeout_is_an_internal_error_without_the_url(self):
        url = "https://bucket.s3.amazonaws.com/x?X-Amz-Signature=supersecret"
        with patch.object(
            video_probe.subprocess, "run", side_effect=subprocess.TimeoutExpired(["ffprobe", url], 60)
        ):
            with pytest.raises(video_probe.VideoProbeTimeoutError) as excinfo:
                video_probe.probe_video_source(url)
        assert "supersecret" not in str(excinfo.value)
        assert excinfo.value.__suppress_context__ is True

    @pytest.mark.parametrize("duration", ["0", "-1", "N/A", "nan", "inf"])
    def test_non_positive_or_non_finite_duration_is_invalid(self, duration):
        stdout = (
            '{"streams":[{"codec_type":"video","width":10,"height":10}],'
            '"format":{"format_name":"mov","duration":"%s"}}' % duration
        )
        result = subprocess.CompletedProcess(["ffprobe"], 0, stdout=stdout, stderr="")
        with patch.object(video_probe.subprocess, "run", return_value=result):
            with pytest.raises(video_probe.InvalidVideoFileError):
                video_probe.probe_video_source("x")

    def test_falls_back_to_the_stream_duration_when_the_container_has_none(self):
        stdout = (
            '{"streams":[{"codec_type":"video","width":10,"height":20,"duration":"12.5"}],'
            '"format":{"format_name":"matroska,webm"}}'
        )
        result = subprocess.CompletedProcess(["ffprobe"], 0, stdout=stdout, stderr="")
        with patch.object(video_probe.subprocess, "run", return_value=result):
            info = video_probe.probe_video_source("x")
        assert info["duration"] == 12.5
        assert info["has_audio"] is False


# --------------------------------------------------------------- job body
class TestExecuteProbeJob:
    def test_probes_the_object_through_a_presigned_get_url(self, tmp_path: Path):
        storage = FakeObjectStorage(files={UPLOAD_KEY: make_video(tmp_path / "v.mp4", seconds=1.0).read_bytes()})

        response = job_handlers.execute_probe_job(ProbeVideoRequest(s3_key=UPLOAD_KEY), storage=storage)

        assert isinstance(response, ProbeVideoResponse)
        assert math.isclose(response.duration, 1.0, abs_tol=0.2)
        assert response.has_video is True
        assert storage.presigned_gets == [(UPLOAD_KEY, job_handlers.PROBE_URL_TTL_SECONDS)]

    def test_missing_object_is_reported_as_invalid_video(self):
        with pytest.raises(video_probe.InvalidVideoFileError):
            job_handlers.execute_probe_job(ProbeVideoRequest(s3_key=UPLOAD_KEY), storage=FakeObjectStorage())

    def test_response_serializes_to_the_contract_fields(self, tmp_path: Path):
        storage = FakeObjectStorage(files={UPLOAD_KEY: make_video(tmp_path / "v.mp4").read_bytes()})
        dumped = job_handlers.execute_probe_job(ProbeVideoRequest(s3_key=UPLOAD_KEY), storage=storage).model_dump(
            mode="json"
        )
        assert set(dumped) == {"duration", "has_video", "has_audio", "width", "height", "format_name"}


class TestMapProbeVideoError:
    def test_invalid_video_is_a_known_422(self):
        failure = job_handlers.map_probe_video_error(video_probe.InvalidVideoFileError("internal details"))
        assert (failure.status_code, failure.detail) == (422, INVALID_VIDEO_DETAIL)

    @pytest.mark.parametrize(
        "exc", [video_probe.VideoProbeTimeoutError("timeout"), RuntimeError("boom"), FileNotFoundError("ffprobe")]
    )
    def test_anything_else_is_left_to_the_generic_500(self, exc):
        assert job_handlers.map_probe_video_error(exc) is None

    def test_job_failure_passes_through(self):
        failure = JobFailure(400, "x")
        assert job_handlers.map_probe_video_error(failure) is failure


# --------------------------------------------------------------- anti-bot (item 4)
class TestYouTubeBotBlock:
    @pytest.mark.parametrize(
        "message",
        [
            "ERROR: [youtube] 1h2fPkJGyaY: Sign in to confirm you’re not a bot. Use --cookies-from-browser",
            "ERROR: [youtube] abc: Sign in to confirm you're not a bot.",
            "ERROR: [youtube] abc: The page needs to be reloaded.",
        ],
    )
    def test_bot_messages_are_classified_as_blocked(self, message):
        error = youtube_downloader._classify_download_error(Exception(message), "https://youtu.be/abc")
        assert isinstance(error, youtube_downloader.YouTubeBotBlockedError)

    def test_bot_block_maps_to_a_known_403_suggesting_upload(self):
        failure = job_handlers.map_download_error(youtube_downloader.YouTubeBotBlockedError("raw yt-dlp text"))
        assert (failure.status_code, failure.detail) == (403, BOT_DETAIL)

    def test_age_restriction_is_still_its_own_error(self):
        error = youtube_downloader._classify_download_error(
            Exception("Sign in to confirm your age. This video may be inappropriate"), "https://youtu.be/abc"
        )
        assert isinstance(error, youtube_downloader.YouTubeAgeRestrictedError)
