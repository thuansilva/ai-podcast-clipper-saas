"""Unit tests for core/backend_jobs.py — the async job contract shared by
main.py (Modal) and local_server.py (spec
docs/historico/superpowers/specs/2026-10-17-backend-jobs-assincronos-webhook-spec.md).

Lean on purpose (no torch/whisperx): runs in the light `backend` CI job.
"""

import threading

import pytest

from core import backend_jobs
from core.backend_jobs import (
    SIGNATURE_HEADER,
    CallbackConfig,
    CallbackConfigError,
    CallbackSender,
    InMemoryJobRegistry,
    JobFailure,
    ModalDictJobRegistry,
    accept_job,
    build_failure_payload,
    build_success_payload,
    cancel_job,
    load_callback_config,
    run_job,
    serialize_payload,
    sign_body,
    verify_signature,
)

SECRET = "test-webhook-secret"
# load_callback_config requires >= 32 chars (Adendo 1, B4); SECRET above is
# only used for the hand-computed signature vector.
CONFIG_SECRET = "test-webhook-secret-0123456789abcdef"
JOB_ID = "proc_abc12345"


# ---------------------------------------------------------------------------
# Signature
# ---------------------------------------------------------------------------


class TestSignature:
    # Vector computed by hand, outside the production code:
    #   hmac.new(b"test-webhook-secret",
    #            b'1700000000.{"job_id":"proc_abc12345","status":"succeeded"}',
    #            hashlib.sha256).hexdigest()
    BODY = b'{"job_id":"proc_abc12345","status":"succeeded"}'
    EXPECTED_HEX = "e579ed44d3abd02a904701dd7cd71b24d83453e83964fc033eca8ce66f2e877a"

    def test_header_matches_hand_computed_vector(self):
        assert sign_body(self.BODY, SECRET, 1700000000) == f"t=1700000000,v1={self.EXPECTED_HEX}"

    def test_header_name_is_the_contract_one(self):
        assert SIGNATURE_HEADER == "X-Backend-Signature"

    def test_verify_accepts_own_signature_inside_window(self):
        header = sign_body(self.BODY, SECRET, 1700000000)
        assert verify_signature(self.BODY, header, SECRET, now=1700000000 + 299)

    def test_verify_rejects_tampered_body(self):
        header = sign_body(self.BODY, SECRET, 1700000000)
        assert not verify_signature(self.BODY + b" ", header, SECRET, now=1700000000)

    def test_verify_rejects_wrong_secret(self):
        header = sign_body(self.BODY, SECRET, 1700000000)
        assert not verify_signature(self.BODY, header, "other", now=1700000000)

    def test_verify_rejects_expired_timestamp(self):
        header = sign_body(self.BODY, SECRET, 1700000000)
        assert not verify_signature(self.BODY, header, SECRET, now=1700000000 + 301)

    @pytest.mark.parametrize("header", ["", "garbage", "t=abc,v1=00", "v1=00", "t=1700000000"])
    def test_verify_rejects_malformed_header(self, header):
        assert not verify_signature(self.BODY, header, SECRET, now=1700000000)


# ---------------------------------------------------------------------------
# Payloads
# ---------------------------------------------------------------------------


class TestPayloads:
    def test_success_payload_shape(self):
        assert build_success_payload(JOB_ID, "process_video", {"success": True}) == {
            "job_id": JOB_ID,
            "job_type": "process_video",
            "status": "succeeded",
            "result": {"success": True},
            "error": None,
        }

    def test_failure_payload_shape(self):
        assert build_failure_payload(JOB_ID, "download_youtube", 404, "gone") == {
            "job_id": JOB_ID,
            "job_type": "download_youtube",
            "status": "failed",
            "result": None,
            "error": {"status_code": 404, "detail": "gone"},
        }

    def test_serialize_is_utf8_json_and_deterministic(self):
        body = serialize_payload({"b": "ção", "a": 1})
        assert isinstance(body, bytes)
        assert body.decode("utf-8") == '{"b":"ção","a":1}'


# ---------------------------------------------------------------------------
# Callback config + production guard
# ---------------------------------------------------------------------------


class TestLoadCallbackConfig:
    def test_reads_url_and_secret(self):
        cfg = load_callback_config(
            {"BACKEND_WEBHOOK_URL": "http://localhost:3000/api/webhooks/backend-jobs", "BACKEND_WEBHOOK_SECRET": CONFIG_SECRET}
        )
        assert cfg == CallbackConfig(url="http://localhost:3000/api/webhooks/backend-jobs", secret=CONFIG_SECRET)

    @pytest.mark.parametrize(
        "env",
        [
            {},
            {"BACKEND_WEBHOOK_URL": "http://localhost:3000/x"},
            {"BACKEND_WEBHOOK_SECRET": CONFIG_SECRET},
            {"BACKEND_WEBHOOK_URL": "", "BACKEND_WEBHOOK_SECRET": CONFIG_SECRET},
            {"BACKEND_WEBHOOK_URL": "http://localhost:3000/x", "BACKEND_WEBHOOK_SECRET": ""},
        ],
    )
    def test_missing_values_raise(self, env):
        with pytest.raises(CallbackConfigError):
            load_callback_config(env)

    @pytest.mark.parametrize(
        "url",
        [
            "http://app.example.com/api/webhooks/backend-jobs",  # not https
            "https://localhost/api/webhooks/backend-jobs",
            "https://127.0.0.1/api/webhooks/backend-jobs",
            "https://10.0.0.5/api/webhooks/backend-jobs",
            "https://app.internal/api/webhooks/backend-jobs",
            "https://frontend/api/webhooks/backend-jobs",  # bare docker name
            "not a url",
        ],
    )
    def test_production_rejects_unsafe_url(self, url):
        with pytest.raises(CallbackConfigError):
            load_callback_config(
                {"APP_ENV": "production", "BACKEND_WEBHOOK_URL": url, "BACKEND_WEBHOOK_SECRET": CONFIG_SECRET}
            )

    def test_production_accepts_public_https(self):
        cfg = load_callback_config(
            {
                "APP_ENV": "production",
                "BACKEND_WEBHOOK_URL": "https://app.example.com/api/webhooks/backend-jobs",
                "BACKEND_WEBHOOK_SECRET": CONFIG_SECRET,
            }
        )
        assert cfg.url.startswith("https://")

    def test_development_allows_localhost_http(self):
        cfg = load_callback_config(
            {"APP_ENV": "development", "BACKEND_WEBHOOK_URL": "http://localhost:3000/x", "BACKEND_WEBHOOK_SECRET": CONFIG_SECRET}
        )
        assert cfg.url == "http://localhost:3000/x"


# ---------------------------------------------------------------------------
# CallbackSender (retry policy)
# ---------------------------------------------------------------------------


class FakePost:
    def __init__(self, outcomes):
        self.outcomes = list(outcomes)
        self.calls = []

    def __call__(self, url, body, headers, timeout):
        self.calls.append({"url": url, "body": body, "headers": dict(headers), "timeout": timeout})
        outcome = self.outcomes.pop(0)
        if isinstance(outcome, Exception):
            raise outcome
        return outcome


def _sender(outcomes, clock_value=1700000000):
    post = FakePost(outcomes)
    sleeps = []
    sender = CallbackSender(
        CallbackConfig(url="http://localhost:3000/hook", secret=SECRET),
        http_post=post,
        sleep=sleeps.append,
        clock=lambda: clock_value,
    )
    return sender, post, sleeps


class TestCallbackSender:
    PAYLOAD = build_success_payload(JOB_ID, "process_video", {"ok": True})

    def test_success_first_try_sends_signed_body(self):
        sender, post, sleeps = _sender([200])
        assert sender.send(self.PAYLOAD) is True
        assert len(post.calls) == 1
        call = post.calls[0]
        assert call["url"] == "http://localhost:3000/hook"
        assert call["body"] == serialize_payload(self.PAYLOAD)
        assert call["headers"]["Content-Type"] == "application/json"
        assert verify_signature(call["body"], call["headers"][SIGNATURE_HEADER], SECRET, now=1700000000)
        assert sleeps == []

    def test_retries_on_5xx_then_succeeds(self):
        sender, post, sleeps = _sender([503, 502, 200])
        assert sender.send(self.PAYLOAD) is True
        assert len(post.calls) == 3
        assert sleeps == [1.0, 4.0]

    def test_retries_on_network_error(self):
        sender, post, _ = _sender([OSError("connection refused"), 200])
        assert sender.send(self.PAYLOAD) is True
        assert len(post.calls) == 2

    def test_gives_up_after_three_attempts(self):
        sender, post, sleeps = _sender([500, 500, 500])
        assert sender.send(self.PAYLOAD) is False
        assert len(post.calls) == 3
        assert sleeps == [1.0, 4.0]

    @pytest.mark.parametrize("status", [400, 401, 404, 409, 413])
    def test_does_not_retry_4xx(self, status):
        sender, post, sleeps = _sender([status])
        assert sender.send(self.PAYLOAD) is False
        assert len(post.calls) == 1
        assert sleeps == []

    def test_each_attempt_is_signed_with_a_fresh_timestamp(self):
        times = iter([1700000000, 1700000100])
        post = FakePost([500, 200])
        sender = CallbackSender(
            CallbackConfig(url="http://localhost:3000/hook", secret=SECRET),
            http_post=post,
            sleep=lambda _s: None,
            clock=lambda: next(times),
        )
        sender.send(self.PAYLOAD)
        assert post.calls[0]["headers"][SIGNATURE_HEADER].startswith("t=1700000000,")
        assert post.calls[1]["headers"][SIGNATURE_HEADER].startswith("t=1700000100,")


# ---------------------------------------------------------------------------
# run_job (always reports, maps errors)
# ---------------------------------------------------------------------------


class RecordingSender:
    def __init__(self, ok=True):
        self.ok = ok
        self.sent = []

    def send(self, payload):
        self.sent.append(payload)
        return self.ok


class DomainError(Exception):
    pass


def _mapper(exc):
    if isinstance(exc, DomainError):
        return JobFailure(422, f"mapped: {exc}")
    return None


class Result:
    def model_dump(self, mode="python"):
        assert mode == "json"
        return {"success": True, "clips": []}


class TestRunJob:
    def test_success_sends_succeeded_with_json_result(self):
        sender = RecordingSender()
        payload = run_job(JOB_ID, "process_video", Result, sender, error_mapper=_mapper)
        assert sender.sent == [payload]
        assert payload["status"] == "succeeded"
        assert payload["result"] == {"success": True, "clips": []}

    def test_plain_dict_result_is_accepted(self):
        sender = RecordingSender()
        run_job(JOB_ID, "download_youtube", lambda: {"s3_key": "k"}, sender)
        assert sender.sent[0]["result"] == {"s3_key": "k"}

    def test_job_failure_is_reported_with_its_status(self):
        sender = RecordingSender()

        def work():
            raise JobFailure(404, "YouTube video unavailable: x")

        run_job(JOB_ID, "download_youtube", work, sender)
        assert sender.sent[0]["error"] == {"status_code": 404, "detail": "YouTube video unavailable: x"}

    def test_mapped_domain_error(self):
        sender = RecordingSender()

        def work():
            raise DomainError("cut too long")

        run_job(JOB_ID, "process_video", work, sender, error_mapper=_mapper)
        assert sender.sent[0]["error"] == {"status_code": 422, "detail": "mapped: cut too long"}

    def test_unexpected_exception_becomes_generic_500_and_is_still_reported(self):
        # Adendo 1 (M2): the exception text never leaves the backend.
        sender = RecordingSender()

        def work():
            raise RuntimeError("boom /etc/secret-path token=abc")

        payload = run_job(JOB_ID, "process_video", work, sender, error_mapper=_mapper)
        assert payload["status"] == "failed"
        assert payload["error"] == {
            "status_code": 500,
            "detail": f"Erro interno no processamento (ref: {JOB_ID})",
        }
        assert len(sender.sent) == 1

    def test_callback_delivery_failure_does_not_raise(self):
        sender = RecordingSender(ok=False)
        run_job(JOB_ID, "process_video", Result, sender)  # must not raise
        assert len(sender.sent) == 1

    def test_base_exception_still_reports_failed_then_propagates(self):
        sender = RecordingSender()

        def work():
            raise KeyboardInterrupt()

        with pytest.raises(KeyboardInterrupt):
            run_job(JOB_ID, "process_video", work, sender)
        assert sender.sent[0]["status"] == "failed"
        assert sender.sent[0]["error"] == {
            "status_code": 500,
            "detail": f"Erro interno no processamento (ref: {JOB_ID})",
        }


# ---------------------------------------------------------------------------
# Idempotency: registries + accept_job
# ---------------------------------------------------------------------------


class FakeModalDict:
    """Same `put(skip_if_exists=True) -> bool` / `pop` semantics as modal.Dict
    (confirmed against modal==1.5.5's `Dict.put` signature and docstring)."""

    def __init__(self):
        self.data = {}

    def put(self, key, value, *, skip_if_exists=False):
        if skip_if_exists and key in self.data:
            return False
        self.data[key] = value
        return True

    def pop(self, key):
        return self.data.pop(key)


@pytest.mark.parametrize("make_registry", [InMemoryJobRegistry, lambda: ModalDictJobRegistry(FakeModalDict())])
class TestRegistries:
    def test_claim_is_true_once(self, make_registry):
        registry = make_registry()
        assert registry.claim(JOB_ID) is True
        assert registry.claim(JOB_ID) is False

    def test_release_allows_reclaim(self, make_registry):
        registry = make_registry()
        registry.claim(JOB_ID)
        registry.release(JOB_ID)
        assert registry.claim(JOB_ID) is True

    def test_release_unknown_is_noop(self, make_registry):
        make_registry().release("never_claimed_1")


def test_in_memory_registry_is_thread_safe():
    registry = InMemoryJobRegistry()
    wins = []
    barrier = threading.Barrier(16)

    def worker():
        barrier.wait()
        wins.append(registry.claim(JOB_ID))

    threads = [threading.Thread(target=worker) for _ in range(16)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert wins.count(True) == 1


class TestAcceptJob:
    def test_first_call_dispatches(self):
        dispatched = []
        response = accept_job(JOB_ID, InMemoryJobRegistry(), lambda: dispatched.append(1))
        assert response == {"job_id": JOB_ID, "status": "accepted"}
        assert dispatched == [1]

    def test_repeat_is_already_accepted_and_never_dispatches_again(self):
        registry = InMemoryJobRegistry()
        dispatched = []
        accept_job(JOB_ID, registry, lambda: dispatched.append(1))
        response = accept_job(JOB_ID, registry, lambda: dispatched.append(2))
        assert response == {"job_id": JOB_ID, "status": "already_accepted"}
        assert dispatched == [1]

    def test_dispatch_failure_releases_claim_and_propagates(self):
        registry = InMemoryJobRegistry()

        def broken():
            raise RuntimeError("spawn failed")

        with pytest.raises(RuntimeError):
            accept_job(JOB_ID, registry, broken)
        # A retry of the same job_id must be able to dispatch for real.
        dispatched = []
        assert accept_job(JOB_ID, registry, lambda: dispatched.append(1))["status"] == "accepted"
        assert dispatched == [1]


def test_background_executor_runs_jobs_in_order_on_a_single_worker():
    executor = backend_jobs.BackgroundJobExecutor()
    seen = []
    threads = set()
    done = threading.Event()

    def make(i):
        def job():
            seen.append(i)
            threads.add(threading.current_thread().name)
            if i == 4:
                done.set()

        return job

    for i in range(5):
        executor.submit(make(i))
    assert done.wait(5)
    assert seen == [0, 1, 2, 3, 4]
    assert len(threads) == 1


def test_background_executor_survives_a_failing_job():
    executor = backend_jobs.BackgroundJobExecutor()
    done = threading.Event()

    def bad():
        raise RuntimeError("x")

    executor.submit(bad)
    executor.submit(done.set)
    assert done.wait(5)


# ---------------------------------------------------------------------------
# Adendo 1 (security review): M1 cancel, M2 generic 500, M3 truncation,
# B3 serialization never raises, B4 no redirects + secret >= 32 chars.
# ---------------------------------------------------------------------------

GENERIC_500 = f"Erro interno no processamento (ref: {JOB_ID})"


class TestGenericInternalErrors:
    @pytest.mark.parametrize("status", [400, 403, 404, 422])
    def test_known_failures_keep_their_detail(self, status):
        sender = RecordingSender()

        def work():
            raise JobFailure(status, "detalhe conhecido")

        run_job(JOB_ID, "download_youtube", work, sender)
        assert sender.sent[0]["error"] == {"status_code": status, "detail": "detalhe conhecido"}

    @pytest.mark.parametrize("status", [500, 502, 409, 401])
    def test_any_other_job_failure_becomes_generic_500(self, status):
        sender = RecordingSender()

        def work():
            raise JobFailure(status, "Failed to download YouTube video: /tmp/x token")

        run_job(JOB_ID, "download_youtube", work, sender)
        assert sender.sent[0]["error"] == {"status_code": 500, "detail": GENERIC_500}

    def test_mapper_returning_a_non_whitelisted_failure_is_sanitized(self):
        sender = RecordingSender()

        def work():
            raise RuntimeError("x")

        run_job(JOB_ID, "process_video", work, sender, error_mapper=lambda e: JobFailure(500, str(e)))
        assert sender.sent[0]["error"]["detail"] == GENERIC_500

    def test_full_exception_goes_to_the_log(self, caplog):
        def work():
            raise RuntimeError("only-in-the-log")

        with caplog.at_level("ERROR"):
            run_job(JOB_ID, "process_video", work, RecordingSender())
        assert "only-in-the-log" in caplog.text


class TestDetailTruncation:
    def test_detail_is_truncated_to_2000_chars(self):
        payload = build_failure_payload(JOB_ID, "process_video", 422, "x" * 5000)
        assert len(payload["error"]["detail"]) == 2000

    def test_short_detail_is_untouched(self):
        assert build_failure_payload(JOB_ID, "process_video", 422, "abc")["error"]["detail"] == "abc"


class TestSerializationNeverRaises:
    def test_lone_surrogate_is_replaced(self):
        body = serialize_payload({"detail": "bad \udc80 char"})
        body.decode("utf-8")  # valid UTF-8

    def test_unserializable_result_sends_minimal_failure_payload(self):
        sender, post, _ = _sender([200])
        payload = build_success_payload(JOB_ID, "process_video", {"when": object()})
        assert sender.send(payload) is True
        sent = json_loads(post.calls[0]["body"])
        assert sent == {
            "job_id": JOB_ID,
            "job_type": "process_video",
            "status": "failed",
            "result": None,
            "error": {"status_code": 500, "detail": GENERIC_500},
        }


def json_loads(body):
    import json

    return json.loads(body)


class TestNoRedirects:
    @pytest.mark.parametrize("status", [301, 302, 307, 308])
    def test_3xx_is_a_non_retryable_failure(self, status):
        sender, post, sleeps = _sender([status])
        assert sender.send(TestCallbackSender.PAYLOAD) is False
        assert len(post.calls) == 1
        assert sleeps == []

    def test_real_http_client_does_not_follow_redirects(self):
        import http.server

        hits = []

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_POST(self):  # noqa: N802
                hits.append(self.path)
                self.rfile.read(int(self.headers.get("Content-Length", "0")))
                if self.path == "/hook":
                    # 302: a default urllib opener WOULD follow it (as GET).
                    self.send_response(302)
                    self.send_header("Location", "/stolen")
                    self.end_headers()
                else:
                    self.send_response(200)
                    self.end_headers()

            def do_GET(self):  # noqa: N802
                hits.append(self.path)
                self.send_response(200)
                self.end_headers()

            def log_message(self, *args):
                pass

        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            url = f"http://127.0.0.1:{server.server_address[1]}/hook"
            sender = CallbackSender(CallbackConfig(url=url, secret=CONFIG_SECRET), sleep=lambda _s: None)
            assert sender.send(TestCallbackSender.PAYLOAD) is False
        finally:
            server.shutdown()
            server.server_close()
        assert hits == ["/hook"]


class TestSecretMinimumLength:
    def test_secret_shorter_than_32_chars_is_rejected(self):
        with pytest.raises(CallbackConfigError):
            load_callback_config({"BACKEND_WEBHOOK_URL": "http://localhost:3000/x", "BACKEND_WEBHOOK_SECRET": "a" * 31})

    def test_secret_with_32_chars_is_accepted(self):
        cfg = load_callback_config({"BACKEND_WEBHOOK_URL": "http://localhost:3000/x", "BACKEND_WEBHOOK_SECRET": "a" * 32})
        assert cfg.secret == "a" * 32

    def test_error_message_never_echoes_the_secret(self):
        with pytest.raises(CallbackConfigError) as exc_info:
            load_callback_config({"BACKEND_WEBHOOK_URL": "http://localhost:3000/x", "BACKEND_WEBHOOK_SECRET": "short-secret"})
        assert "short-secret" not in str(exc_info.value)


class TestCancellation:
    def test_cancelled_job_reports_nothing_even_on_success(self):
        sender = RecordingSender()
        run_job(JOB_ID, "process_video", Result, sender, is_cancelled=lambda: True)
        assert sender.sent == []

    def test_cancelled_job_reports_nothing_on_failure(self):
        sender = RecordingSender()

        def work():
            raise RuntimeError("x")

        run_job(JOB_ID, "process_video", work, sender, is_cancelled=lambda: True)
        assert sender.sent == []


@pytest.mark.parametrize("make_registry", [InMemoryJobRegistry, lambda: ModalDictJobRegistry(FakeModalDictWithGet())])
class TestRegistryHandles:
    def test_accept_job_records_the_dispatch_handle(self, make_registry):
        registry = make_registry()
        accept_job(JOB_ID, registry, lambda: "fc-123")
        assert registry.get_handle(JOB_ID) == "fc-123"

    def test_unknown_job_has_no_handle(self, make_registry):
        assert make_registry().get_handle("never_seen_1") is None

    def test_cancel_known_job_calls_canceller_with_handle(self, make_registry):
        registry = make_registry()
        accept_job(JOB_ID, registry, lambda: "fc-123")
        cancelled = []
        assert cancel_job(JOB_ID, registry, cancelled.append) == {"job_id": JOB_ID, "status": "cancel_requested"}
        assert cancelled == ["fc-123"]

    def test_cancel_unknown_job_is_ok_and_blocks_a_later_dispatch(self, make_registry):
        registry = make_registry()
        cancelled = []
        assert cancel_job(JOB_ID, registry, cancelled.append)["status"] == "cancel_requested"
        assert cancelled == []
        dispatched = []
        assert accept_job(JOB_ID, registry, lambda: dispatched.append(1))["status"] == "already_accepted"
        assert dispatched == []

    def test_cancel_is_idempotent_and_canceller_errors_are_swallowed(self, make_registry):
        registry = make_registry()
        accept_job(JOB_ID, registry, lambda: "fc-123")

        def broken(_handle):
            raise RuntimeError("modal down")

        assert cancel_job(JOB_ID, registry, broken)["status"] == "cancel_requested"
        assert cancel_job(JOB_ID, registry, broken)["status"] == "cancel_requested"


class FakeModalDictWithGet(FakeModalDict):
    def get(self, key, default=None):
        return self.data.get(key, default)


def test_executor_skips_a_job_cancelled_while_queued():
    executor = backend_jobs.BackgroundJobExecutor()
    release = threading.Event()
    ran = []
    first_started = threading.Event()

    def first():
        first_started.set()
        release.wait(5)

    executor.submit(first)
    assert first_started.wait(5)
    handle = executor.submit(lambda: ran.append("second"))
    handle.cancel()
    done = threading.Event()
    executor.submit(done.set)
    release.set()
    assert done.wait(5)
    assert ran == []


def test_executor_handle_reports_cancellation():
    handle = backend_jobs.LocalJobHandle()
    assert handle.is_cancelled() is False
    handle.cancel()
    assert handle.is_cancelled() is True
