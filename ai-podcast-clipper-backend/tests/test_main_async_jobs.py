"""Modal side (main.py) of the async job contract (spec 2026-10-17).

The web endpoints are light CPU functions: auth -> rate limit -> schema ->
callback config -> idempotency (modal.Dict) -> `.spawn()` of the worker,
answering 202 right away. The workers run the shared core job bodies and
always report through the signed callback.

No live Modal here: the raw functions behind the decorators are mounted on a
plain FastAPI app (same `_get_raw_f` approach as the other main.py tests),
`_job_registry` is swapped for the in-memory registry and the `_spawn_*`
helpers for mocks.
"""

import ast
import pathlib
import types
import warnings
from unittest.mock import MagicMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import main
from core.backend_jobs import InMemoryJobRegistry
from core.schemas import DownloadYouTubeRequest, ProcessVideoRequest, ProcessVideoResponse
from core.video_probe import ManualCutExceedsVideoDurationError
from main import AiPodcastClipper
from tests.manual_cuts_fixture import load_manual_cuts_payload

AUTH = {"Authorization": "Bearer test-secret"}
URL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
KEY = "youtube/3f2b8c1e-9a4d-4e6b-8f1a-2c3d4e5f6a7b/original.mp4"

UnderlyingClipper = (
    AiPodcastClipper._get_user_cls() if hasattr(AiPodcastClipper, "_get_user_cls") else AiPodcastClipper
)


def _raw(obj):
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        for name in ("_get_raw_f", "get_raw_f"):
            getter = getattr(obj, name, None)
            if callable(getter):
                return getter()
    return obj


class RecordingSender:
    def __init__(self):
        self.sent = []

    def send(self, payload):
        self.sent.append(payload)
        return True


@pytest.fixture
def modal_env(monkeypatch):
    monkeypatch.setenv("AUTH_TOKEN", "test-secret")
    monkeypatch.setenv("BACKEND_WEBHOOK_URL", "http://localhost:3000/api/webhooks/backend-jobs")
    monkeypatch.setenv("BACKEND_WEBHOOK_SECRET", "whsec-test-0123456789abcdef0123456789")
    registry = InMemoryJobRegistry()
    monkeypatch.setattr(main, "_job_registry", lambda: registry)
    spawn_process = MagicMock(return_value="fc-process-1")
    spawn_download = MagicMock(return_value="fc-download-1")
    spawn_probe = MagicMock(return_value="fc-probe-1")
    cancel_call = MagicMock()
    monkeypatch.setattr(main, "_spawn_process_job", spawn_process)
    monkeypatch.setattr(main, "_spawn_download_job", spawn_download)
    monkeypatch.setattr(main, "_spawn_probe_job", spawn_probe)
    monkeypatch.setattr(main, "_cancel_function_call", cancel_call)
    app = FastAPI()
    app.post("/process_video")(_raw(main.process_video))
    app.post("/download_youtube")(_raw(main.download_youtube))
    app.post("/cancel_job")(_raw(main.cancel_job))
    app.post("/probe_video")(_raw(main.probe_video))
    return types.SimpleNamespace(
        client=TestClient(app),
        registry=registry,
        spawn_process=spawn_process,
        spawn_download=spawn_download,
        spawn_probe=spawn_probe,
        cancel_call=cancel_call,
    )


def _process_payload(job_id="proc_file1234_run1"):
    payload = load_manual_cuts_payload()
    payload["job_id"] = job_id
    return payload


class TestProcessVideoEndpoint:
    def test_accepts_with_202_and_spawns_worker_with_core_request(self, modal_env):
        response = modal_env.client.post("/process_video", json=_process_payload(), headers=AUTH)

        assert response.status_code == 202
        assert response.json() == {"job_id": "proc_file1234_run1", "status": "accepted"}
        modal_env.spawn_process.assert_called_once()
        job_id, data = modal_env.spawn_process.call_args.args
        assert job_id == "proc_file1234_run1"
        assert "job_id" not in data
        # what the worker receives rebuilds the exact core request
        assert ProcessVideoRequest.model_validate(data).model_dump() == ProcessVideoRequest.model_validate(
            load_manual_cuts_payload()
        ).model_dump()

    def test_same_job_id_is_idempotent(self, modal_env):
        modal_env.client.post("/process_video", json=_process_payload(), headers=AUTH)
        response = modal_env.client.post("/process_video", json=_process_payload(), headers=AUTH)

        assert response.status_code == 202
        assert response.json()["status"] == "already_accepted"
        assert modal_env.spawn_process.call_count == 1

    def test_missing_job_id_is_422_without_spawn(self, modal_env):
        response = modal_env.client.post("/process_video", json=load_manual_cuts_payload(), headers=AUTH)
        assert response.status_code == 422
        modal_env.spawn_process.assert_not_called()

    def test_wrong_token_is_401_without_spawn(self, modal_env):
        response = modal_env.client.post(
            "/process_video", json=_process_payload(), headers={"Authorization": "Bearer nope"}
        )
        assert response.status_code == 401
        modal_env.spawn_process.assert_not_called()

    def test_missing_callback_config_is_500_and_nothing_is_claimed(self, modal_env, monkeypatch):
        monkeypatch.delenv("BACKEND_WEBHOOK_SECRET")
        response = modal_env.client.post("/process_video", json=_process_payload(), headers=AUTH)
        assert response.status_code == 500
        # Adendo 1 (M2): generic text, never the env var names/URL.
        assert "BACKEND_WEBHOOK" not in response.text
        assert "localhost" not in response.text
        modal_env.spawn_process.assert_not_called()
        assert modal_env.registry.claim("proc_file1234_run1") is True

    def test_spawn_failure_is_500_and_a_retry_dispatches_again(self, modal_env):
        modal_env.spawn_process.side_effect = [RuntimeError("modal down"), None]
        first = modal_env.client.post("/process_video", json=_process_payload(), headers=AUTH)
        second = modal_env.client.post("/process_video", json=_process_payload(), headers=AUTH)
        assert first.status_code == 500
        assert "modal down" not in first.text
        assert second.status_code == 202
        assert second.json()["status"] == "accepted"
        assert modal_env.spawn_process.call_count == 2


class TestDownloadYouTubeEndpoint:
    def test_accepts_with_202_and_spawns_worker(self, modal_env):
        response = modal_env.client.post(
            "/download_youtube", json={"url": URL, "s3_key": KEY, "job_id": "dl_file1234_run1"}, headers=AUTH
        )
        assert response.status_code == 202
        assert response.json() == {"job_id": "dl_file1234_run1", "status": "accepted"}
        job_id, data = modal_env.spawn_download.call_args.args
        assert job_id == "dl_file1234_run1"
        assert DownloadYouTubeRequest.model_validate(data).s3_key == KEY
        assert "job_id" not in data

    @pytest.mark.parametrize("bad_url", ["http://169.254.169.254/latest/meta-data/", "https://youtube.com.evil.com/x"])
    def test_non_youtube_host_is_sync_400(self, modal_env, bad_url):
        response = modal_env.client.post(
            "/download_youtube", json={"url": bad_url, "job_id": "dl_file1234_run1"}, headers=AUTH
        )
        assert response.status_code == 400
        modal_env.spawn_download.assert_not_called()

    def test_same_job_id_is_idempotent(self, modal_env):
        body = {"url": URL, "job_id": "dl_file1234_run1"}
        modal_env.client.post("/download_youtube", json=body, headers=AUTH)
        response = modal_env.client.post("/download_youtube", json=body, headers=AUTH)
        assert response.json()["status"] == "already_accepted"
        assert modal_env.spawn_download.call_count == 1


class TestCancelJobEndpoint:
    def test_cancels_the_recorded_function_call(self, modal_env):
        modal_env.client.post("/process_video", json=_process_payload(), headers=AUTH)
        response = modal_env.client.post("/cancel_job", json={"job_id": "proc_file1234_run1"}, headers=AUTH)
        assert response.status_code == 202
        assert response.json() == {"job_id": "proc_file1234_run1", "status": "cancel_requested"}
        modal_env.cancel_call.assert_called_once_with("fc-process-1")

    def test_unknown_job_is_202_and_blocks_a_later_dispatch(self, modal_env):
        response = modal_env.client.post("/cancel_job", json={"job_id": "proc_never_sent1"}, headers=AUTH)
        assert response.status_code == 202
        modal_env.cancel_call.assert_not_called()
        later = modal_env.client.post("/process_video", json=_process_payload("proc_never_sent1"), headers=AUTH)
        assert later.json()["status"] == "already_accepted"
        modal_env.spawn_process.assert_not_called()

    def test_is_idempotent_even_if_modal_cancel_fails(self, modal_env):
        modal_env.client.post("/process_video", json=_process_payload(), headers=AUTH)
        modal_env.cancel_call.side_effect = RuntimeError("modal down")
        for _ in range(2):
            response = modal_env.client.post("/cancel_job", json={"job_id": "proc_file1234_run1"}, headers=AUTH)
            assert response.status_code == 202

    def test_wrong_token_is_401(self, modal_env):
        response = modal_env.client.post(
            "/cancel_job", json={"job_id": "proc_file1234_run1"}, headers={"Authorization": "Bearer nope"}
        )
        assert response.status_code == 401
        modal_env.cancel_call.assert_not_called()

    @pytest.mark.parametrize("body", [{"job_id": "bad id!"}, {"job_id": "proc_file1234_run1", "extra": 1}, {}])
    def test_invalid_body_is_422(self, modal_env, body):
        assert modal_env.client.post("/cancel_job", json=body, headers=AUTH).status_code == 422


class TestModalHandles:
    def test_spawn_helpers_return_the_function_call_id(self, monkeypatch):
        call = types.SimpleNamespace(object_id="fc-abc")
        fake_fn = types.SimpleNamespace(spawn=MagicMock(return_value=call))
        monkeypatch.setattr(main, "run_download_job", fake_fn)
        assert main._spawn_download_job("dl_file1234_run1", {"url": URL}) == "fc-abc"
        fake_fn.spawn.assert_called_once_with("dl_file1234_run1", {"url": URL})

    def test_spawn_process_helper_returns_the_function_call_id(self, monkeypatch):
        call = types.SimpleNamespace(object_id="fc-gpu")
        instance = types.SimpleNamespace(run_process_job=types.SimpleNamespace(spawn=MagicMock(return_value=call)))
        monkeypatch.setattr(main, "AiPodcastClipper", lambda: instance)
        assert main._spawn_process_job("proc_file1234_run1", {"s3_key": KEY}) == "fc-gpu"

    def test_cancel_uses_function_call_from_id(self, monkeypatch):
        fc = MagicMock()
        from_id = MagicMock(return_value=fc)
        monkeypatch.setattr(main.modal.FunctionCall, "from_id", from_id)
        main._cancel_function_call("fc-abc")
        from_id.assert_called_once_with("fc-abc")
        fc.cancel.assert_called_once_with()


class TestWorkers:
    def _fake_clipper(self):
        fake = MagicMock()
        fake.transcriber = MagicMock()
        fake.moments_provider = MagicMock()
        fake.storage = MagicMock()
        return fake

    def test_process_worker_runs_shared_pipeline_and_reports_success(self, monkeypatch):
        sender = RecordingSender()
        monkeypatch.setattr(main, "_make_callback_sender", lambda: sender)
        data = ProcessVideoRequest.model_validate(load_manual_cuts_payload()).model_dump(mode="json")
        pipeline = MagicMock(return_value=ProcessVideoResponse(file_id=data["s3_key"], clips=[{"title": "A"}]))
        monkeypatch.setattr(main, "run_video_processing_pipeline", pipeline)
        clipper = self._fake_clipper()

        _raw(UnderlyingClipper.run_process_job)(clipper, "proc_file1234_run1", data)

        kwargs = pipeline.call_args.kwargs
        assert kwargs["request"].mode == "manual"
        assert kwargs["transcriber"] is clipper.transcriber
        assert kwargs["moments_provider"] is clipper.moments_provider
        assert kwargs["storage"] is clipper.storage
        assert sender.sent == [
            {
                "job_id": "proc_file1234_run1",
                "job_type": "process_video",
                "status": "succeeded",
                "result": {"success": True, "file_id": data["s3_key"], "clips": [{"title": "A"}]},
                "error": None,
            }
        ]

    def test_process_worker_reports_manual_cut_error_as_422(self, monkeypatch):
        sender = RecordingSender()
        monkeypatch.setattr(main, "_make_callback_sender", lambda: sender)
        monkeypatch.setattr(
            main, "run_video_processing_pipeline", MagicMock(side_effect=ManualCutExceedsVideoDurationError("ends at 20s"))
        )
        data = ProcessVideoRequest.model_validate(load_manual_cuts_payload()).model_dump(mode="json")

        _raw(UnderlyingClipper.run_process_job)(self._fake_clipper(), "proc_file1234_run1", data)

        assert sender.sent[0]["status"] == "failed"
        assert sender.sent[0]["error"] == {"status_code": 422, "detail": "ends at 20s"}

    def test_process_worker_reports_unexpected_error_as_generic_500(self, monkeypatch):
        sender = RecordingSender()
        monkeypatch.setattr(main, "_make_callback_sender", lambda: sender)
        monkeypatch.setattr(main, "run_video_processing_pipeline", MagicMock(side_effect=RuntimeError("cuda oom at /x")))
        data = ProcessVideoRequest.model_validate(load_manual_cuts_payload()).model_dump(mode="json")

        _raw(UnderlyingClipper.run_process_job)(self._fake_clipper(), "proc_file1234_run1", data)

        assert sender.sent[0]["error"] == {
            "status_code": 500,
            "detail": "Erro interno no processamento (ref: proc_file1234_run1)",
        }

    def test_download_worker_runs_shared_downloader_and_reports(self, monkeypatch):
        sender = RecordingSender()
        monkeypatch.setattr(main, "_make_callback_sender", lambda: sender)
        storage = object()
        monkeypatch.setattr(main, "create_object_storage", lambda: storage)
        downloader = MagicMock(return_value={"s3_key": KEY, "title": "P", "duration": 212, "thumbnail": None})
        monkeypatch.setattr(main, "download_youtube_to_s3", downloader)

        _raw(main.run_download_job)("dl_file1234_run1", {"url": URL, "s3_key": KEY})

        assert downloader.call_args.kwargs["storage"] is storage
        assert sender.sent[0]["status"] == "succeeded"
        assert sender.sent[0]["result"]["s3_key"] == KEY
        assert sender.sent[0]["job_type"] == "download_youtube"

    def test_download_worker_maps_unavailable_to_404(self, monkeypatch):
        from core.youtube_downloader import YouTubeVideoUnavailableError

        sender = RecordingSender()
        monkeypatch.setattr(main, "_make_callback_sender", lambda: sender)
        monkeypatch.setattr(main, "create_object_storage", lambda: object())
        monkeypatch.setattr(main, "download_youtube_to_s3", MagicMock(side_effect=YouTubeVideoUnavailableError("gone")))

        _raw(main.run_download_job)("dl_file1234_run1", {"url": URL})

        assert sender.sent[0]["error"] == {"status_code": 404, "detail": "YouTube video unavailable: gone"}


# ---------------------------------------------------------------------------
# Modal infra declarations (source-level, like test_modal_gpu_concurrency_cap)
# ---------------------------------------------------------------------------

MAIN_PY = pathlib.Path(main.__file__)


def _decorators(name):
    tree = ast.parse(MAIN_PY.read_text())
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.ClassDef)) and node.name == name:
            return node
    raise AssertionError(name)


def _call_kwargs(decorator):
    return {kw.arg: ast.unparse(kw.value) for kw in decorator.keywords if kw.arg}


def test_process_video_endpoint_is_a_plain_function_without_gpu():
    node = _decorators("process_video")
    assert isinstance(node, ast.FunctionDef)
    app_function = [d for d in node.decorator_list if isinstance(d, ast.Call) and getattr(d.func, "attr", "") == "function"]
    assert app_function, "process_video must be an @app.function endpoint (not the GPU class)"
    assert "gpu" not in _call_kwargs(app_function[0])


def test_gpu_class_no_longer_exposes_a_web_endpoint_but_a_worker_method():
    node = _decorators("AiPodcastClipper")
    names = {item.name for item in node.body if isinstance(item, ast.FunctionDef)}
    assert "run_process_job" in names
    assert "process_video" not in names


def test_download_worker_keeps_cpu_timeout():
    node = _decorators("run_download_job")
    app_function = [d for d in node.decorator_list if isinstance(d, ast.Call) and getattr(d.func, "attr", "") == "function"]
    kwargs = _call_kwargs(app_function[0])
    assert kwargs.get("timeout") == "600"
    assert "gpu" not in kwargs


def test_download_worker_has_the_same_container_cap_as_the_gpu():
    # Adendo 1 (A1).
    node = _decorators("run_download_job")
    app_function = [d for d in node.decorator_list if isinstance(d, ast.Call) and getattr(d.func, "attr", "") == "function"]
    assert _call_kwargs(app_function[0]).get("max_containers") == "2"


def test_cancel_job_is_a_light_function_on_the_default_image():
    node = _decorators("cancel_job")
    app_function = [d for d in node.decorator_list if isinstance(d, ast.Call) and getattr(d.func, "attr", "") == "function"]
    assert app_function
    kwargs = _call_kwargs(app_function[0])
    assert "gpu" not in kwargs
    assert "image" not in kwargs


# ---------------------------------------------------------------------------
# probe_video (spec 2026-10-18, upload direto)
# ---------------------------------------------------------------------------

UPLOAD_KEY = "uploads/user_2abcXYZ/3f2b8c1e-9a4d-4e6b-8f1a-2c3d4e5f6a7b/meu_podcast.mp4"


class TestProbeVideoEndpoint:
    def test_accepts_with_202_and_spawns_the_cpu_worker(self, modal_env):
        response = modal_env.client.post(
            "/probe_video", json={"s3_key": UPLOAD_KEY, "job_id": "probe_file1234_run1"}, headers=AUTH
        )
        assert response.status_code == 202
        assert response.json() == {"job_id": "probe_file1234_run1", "status": "accepted"}
        job_id, data = modal_env.spawn_probe.call_args.args
        assert (job_id, data) == ("probe_file1234_run1", {"s3_key": UPLOAD_KEY})

    def test_same_job_id_is_idempotent(self, modal_env):
        body = {"s3_key": UPLOAD_KEY, "job_id": "probe_file1234_run1"}
        modal_env.client.post("/probe_video", json=body, headers=AUTH)
        response = modal_env.client.post("/probe_video", json=body, headers=AUTH)
        assert response.json()["status"] == "already_accepted"
        assert modal_env.spawn_probe.call_count == 1

    def test_wrong_token_is_401_without_spawn(self, modal_env):
        response = modal_env.client.post(
            "/probe_video",
            json={"s3_key": UPLOAD_KEY, "job_id": "probe_file1234_run1"},
            headers={"Authorization": "Bearer nope"},
        )
        assert response.status_code == 401
        modal_env.spawn_probe.assert_not_called()

    @pytest.mark.parametrize(
        "body",
        [{"s3_key": KEY, "job_id": "probe_file1234_run1"}, {"s3_key": UPLOAD_KEY}, {"s3_key": "/etc/passwd", "job_id": "probe_file1234_run1"}],
    )
    def test_invalid_body_is_422_without_spawn(self, modal_env, body):
        assert modal_env.client.post("/probe_video", json=body, headers=AUTH).status_code == 422
        modal_env.spawn_probe.assert_not_called()

    def test_cancel_reaches_a_probe_job_too(self, modal_env):
        modal_env.client.post("/probe_video", json={"s3_key": UPLOAD_KEY, "job_id": "probe_file1234_run2"}, headers=AUTH)
        modal_env.client.post("/cancel_job", json={"job_id": "probe_file1234_run2"}, headers=AUTH)
        modal_env.cancel_call.assert_called_once_with("fc-probe-1")


class TestProbeWorker:
    def test_reports_the_measured_duration(self, monkeypatch, tmp_path):
        from tests.storage_fakes import FakeObjectStorage
        from tests.video_fixtures import make_video

        sender = RecordingSender()
        monkeypatch.setattr(main, "_make_callback_sender", lambda: sender)
        storage = FakeObjectStorage(files={UPLOAD_KEY: make_video(tmp_path / "v.mp4", seconds=2.0).read_bytes()})
        monkeypatch.setattr(main, "create_object_storage", lambda: storage)

        _raw(main.run_probe_job)("probe_file1234_run1", {"s3_key": UPLOAD_KEY})

        payload = sender.sent[0]
        assert (payload["job_type"], payload["status"]) == ("probe_video", "succeeded")
        assert 1.8 <= payload["result"]["duration"] <= 2.2

    def test_invalid_video_is_reported_as_422(self, monkeypatch):
        from tests.storage_fakes import FakeObjectStorage

        sender = RecordingSender()
        monkeypatch.setattr(main, "_make_callback_sender", lambda: sender)
        monkeypatch.setattr(main, "create_object_storage", lambda: FakeObjectStorage(files={UPLOAD_KEY: b"not a video"}))

        _raw(main.run_probe_job)("probe_file1234_run1", {"s3_key": UPLOAD_KEY})

        assert sender.sent[0]["error"] == {"status_code": 422, "detail": "O arquivo enviado não é um vídeo válido."}


def test_probe_worker_is_a_capped_cpu_function():
    node = _decorators("run_probe_job")
    app_function = [d for d in node.decorator_list if isinstance(d, ast.Call) and getattr(d.func, "attr", "") == "function"]
    kwargs = _call_kwargs(app_function[0])
    assert kwargs.get("image") == "cpu_image"
    assert kwargs.get("timeout") == "120"
    assert kwargs.get("max_containers") == "2"
    assert "gpu" not in kwargs


def test_probe_video_endpoint_is_a_light_function_on_the_default_image():
    node = _decorators("probe_video")
    app_function = [d for d in node.decorator_list if isinstance(d, ast.Call) and getattr(d.func, "attr", "") == "function"]
    assert app_function
    kwargs = _call_kwargs(app_function[0])
    assert "gpu" not in kwargs and "image" not in kwargs

