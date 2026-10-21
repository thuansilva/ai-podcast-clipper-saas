/**
 * @vitest-environment node
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fetch as undiciFetch } from "undici";

vi.mock("undici", () => ({ Agent: vi.fn(), fetch: vi.fn() }));
vi.mock("~/env", () => ({
  env: { AUTH_TOKEN: "mock-token", PROCESS_VIDEO_ENDPOINT: "https://modal.run/process_video" },
}));

import {
  awaitBackendJobResult,
  readBackendJobResult,
  buildBackendJobId,
  dispatchBackendJob,
  dispatchWithUserGate,
  getCancelJobEndpoint,
  BACKEND_JOB_TIMEOUTS,
  USER_BUSY_MESSAGE,
  USER_SLOT_MAX_ATTEMPTS,
  USER_SLOT_WAIT,
} from "~/inngest/backend-jobs";
import { BACKEND_JOB_COMPLETED_EVENT } from "~/inngest/backend-job-events";
import type { PipelineStep } from "~/inngest/functions";
import { InMemoryBackendJobRepository } from "../../mocks/in-memory-backend-job-repository";

function mockStep(waitResult: unknown = { data: { jobId: "x" } }) {
  return {
    run: vi.fn(async (_n: string, fn: () => unknown) => await fn()),
    waitForEvent: vi.fn(async () => waitResult),
    sleep: vi.fn(async () => undefined),
  } as unknown as PipelineStep & {
    run: ReturnType<typeof vi.fn>;
    waitForEvent: ReturnType<typeof vi.fn>;
    sleep: ReturnType<typeof vi.fn>;
  };
}

function accepted(jobId: string, status = "accepted") {
  return new Response(JSON.stringify({ job_id: jobId, status }), { status: 202 });
}

describe("buildBackendJobId", () => {
  it("é determinístico e respeita o regex da spec", () => {
    const id = buildBackendJobId("proc", "cmfile123", "01HRUNID");
    expect(id).toBe("proc_cmfile123_01HRUNID");
    expect(buildBackendJobId("proc", "cmfile123", "01HRUNID")).toBe(id);
    expect(/^[A-Za-z0-9_-]{8,128}$/.test(id)).toBe(true);
  });

  it("troca caracteres fora do regex e limita a 128", () => {
    const id = buildBackendJobId("appdl", "a:b/c", "r".repeat(300));
    expect(/^[A-Za-z0-9_-]{8,128}$/.test(id)).toBe(true);
    expect(id.startsWith("appdl_a-b-c_")).toBe(true);
  });
});

describe("dispatchBackendJob", () => {
  let repo: InMemoryBackendJobRepository;
  beforeEach(() => {
    vi.mocked(undiciFetch).mockReset();
    repo = new InMemoryBackendJobRepository();
  });

  it("cria o job como dispatched ANTES do POST e envia job_id no corpo, sem dispatcher sem timeout", async () => {
    vi.mocked(undiciFetch).mockImplementation((async () => {
      expect((await repo.findById("proc_file1_run1"))?.status).toBe("dispatched");
      return accepted("proc_file1_run1");
    }) as any);

    const out = await dispatchBackendJob({
      jobId: "proc_file1_run1",
      jobType: "process_video",
      endpoint: "https://modal.run/process_video",
      body: { s3_key: "uploads/x.mp4" },
      repo,
    });

    expect(out).toEqual({ jobId: "proc_file1_run1", alreadyCompleted: false });
    const [url, init] = vi.mocked(undiciFetch).mock.calls[0]!;
    expect(url).toBe("https://modal.run/process_video");
    expect(JSON.parse((init as any).body)).toEqual({ s3_key: "uploads/x.mp4", job_id: "proc_file1_run1" });
    expect((init as any).headers.Authorization).toBe("Bearer mock-token");
    expect((init as any).dispatcher).toBeUndefined();
  });

  it("aceita already_accepted (retry do step com o mesmo job_id)", async () => {
    vi.mocked(undiciFetch).mockResolvedValue(accepted("proc_file1_run1", "already_accepted") as any);
    const out = await dispatchBackendJob({
      jobId: "proc_file1_run1",
      jobType: "process_video",
      endpoint: "https://modal.run/process_video",
      body: {},
      repo,
    });
    expect(out.alreadyCompleted).toBe(false);
  });

  it("não reenvia ao backend se o job já foi concluído (retry depois do callback)", async () => {
    await repo.ensureDispatched("proc_file1_run1", "process_video");
    await repo.complete("proc_file1_run1", { status: "succeeded", result: { clips: [] } });
    const out = await dispatchBackendJob({
      jobId: "proc_file1_run1",
      jobType: "process_video",
      endpoint: "https://modal.run/process_video",
      body: {},
      repo,
    });
    expect(out.alreadyCompleted).toBe(true);
    expect(undiciFetch).not.toHaveBeenCalled();
  });

  it.each([
    ["process_video", 422, "bad cut", "Modal GPU processing failed with status 422: bad cut"],
    ["download_youtube", 400, "invalid host", "YouTube download failed with HTTP 400: invalid host"],
  ] as const)("erro síncrono de %s mantém a mensagem de hoje", async (jobType, status, text, msg) => {
    vi.mocked(undiciFetch).mockResolvedValue(new Response(text, { status }) as any);
    await expect(
      dispatchBackendJob({ jobId: "job_file1_run1", jobType, endpoint: "https://x", body: {}, repo }),
    ).rejects.toThrow(msg);
  });

  it("2xx diferente de 202 é erro (backend antigo, síncrono)", async () => {
    vi.mocked(undiciFetch).mockResolvedValue(new Response("{}", { status: 200 }) as any);
    await expect(
      dispatchBackendJob({ jobId: "proc_file1_run1", jobType: "process_video", endpoint: "https://x", body: {}, repo }),
    ).rejects.toThrow(/202/);
  });
});

describe("awaitBackendJobResult", () => {
  let repo: InMemoryBackendJobRepository;
  beforeEach(async () => {
    repo = new InMemoryBackendJobRepository();
    await repo.ensureDispatched("proc_file1_run1", "process_video");
  });

  it("espera o evento filtrando pelo jobId e com o timeout do tipo, depois lê o banco", async () => {
    await repo.complete("proc_file1_run1", { status: "succeeded", result: { clips: [{ s3_key: "a" }] } });
    const step = mockStep();
    const result = await awaitBackendJobResult({
      step,
      jobId: "proc_file1_run1",
      jobType: "process_video",
      alreadyCompleted: false,
      waitStepId: "wait-gpu-job",
      loadStepId: "load-gpu-job-result",
      repo,
    });
    // LGPD: o retorno do step (histórico do Inngest Cloud) não carrega o result.
    expect(result).toEqual({ jobId: "proc_file1_run1", status: "succeeded" });
    expect(step.waitForEvent).toHaveBeenCalledWith("wait-gpu-job", {
      event: BACKEND_JOB_COMPLETED_EVENT,
      timeout: BACKEND_JOB_TIMEOUTS.process_video,
      if: "async.data.jobId == 'proc_file1_run1'",
    });
    expect(step.run).toHaveBeenCalledWith("load-gpu-job-result", expect.any(Function));
  });

  it("LGPD: o valor devolvido pelo step nunca contém o result (transcrição)", async () => {
    await repo.complete("proc_file1_run1", {
      status: "succeeded",
      result: { clips: [{ words: [{ word: "segredo-da-transcricao" }] }] },
    });
    const step = mockStep();
    await awaitBackendJobResult({
      step, jobId: "proc_file1_run1", jobType: "process_video",
      alreadyCompleted: false, waitStepId: "w", loadStepId: "l", repo,
    });
    const stepReturns = await Promise.all(
      step.run.mock.results.map((r: { value: unknown }) => r.value),
    );
    expect(JSON.stringify(stepReturns)).not.toContain("segredo-da-transcricao");
    expect(JSON.stringify(stepReturns)).not.toContain("clips");
  });

  it("com project, devolve só a projeção (metadados), não o result inteiro", async () => {
    await repo.complete("proc_file1_run1", {
      status: "succeeded",
      result: { duration: 12.2, extra: "descartado" },
    });
    const out = await awaitBackendJobResult({
      step: mockStep(), jobId: "proc_file1_run1", jobType: "process_video",
      alreadyCompleted: false, waitStepId: "w", loadStepId: "l", repo,
      project: (r) => Math.ceil(Number(r.duration)),
    });
    expect(out).toBe(13);
  });

  it("readBackendJobResult lê o result do banco; job removido/ não concluído lança", async () => {
    await repo.complete("proc_file1_run1", { status: "succeeded", result: { clips: [] } });
    await expect(readBackendJobResult("proc_file1_run1", repo)).resolves.toEqual({ clips: [] });
    await repo.deleteByUserId("ninguem");
    await repo.ensureDispatched("proc_pending", "process_video", "u1");
    await expect(readBackendJobResult("proc_pending", repo)).rejects.toThrow(/indisponível/);
    await expect(readBackendJobResult("nao_existe", repo)).rejects.toThrow(/indisponível/);
  });

  it("timeouts são 15m (download), 20m (processamento) e 5m (probe do upload)", () => {
    expect(BACKEND_JOB_TIMEOUTS).toEqual({ download_youtube: "15m", process_video: "20m", probe_video: "5m" });
  });

  it("evento não chegou (null) mas o banco já está succeeded -> segue (corrida do callback adiantado)", async () => {
    await repo.complete("proc_file1_run1", { status: "succeeded", result: { clips: [] } });
    const result = await awaitBackendJobResult({
      step: mockStep(null),
      jobId: "proc_file1_run1",
      jobType: "process_video",
      alreadyCompleted: false,
      waitStepId: "w",
      loadStepId: "l",
      repo,
    });
    expect(result).toEqual({ jobId: "proc_file1_run1", status: "succeeded" });
  });

  it("job já concluído no disparo -> não espera evento", async () => {
    await repo.complete("proc_file1_run1", { status: "succeeded", result: { clips: [] } });
    const step = mockStep();
    await awaitBackendJobResult({
      step,
      jobId: "proc_file1_run1",
      jobType: "process_video",
      alreadyCompleted: true,
      waitStepId: "w",
      loadStepId: "l",
      repo,
    });
    expect(step.waitForEvent).not.toHaveBeenCalled();
  });

  it.each([
    ["process_video", 422, "cut beyond video", "Modal GPU processing failed with status 422: cut beyond video"],
    ["download_youtube", 404, "Video unavailable", "YouTube download failed with HTTP 404: Video unavailable"],
  ] as const)("failed de %s lança a mesma mensagem do fluxo síncrono", async (jobType, status, detail, msg) => {
    await repo.ensureDispatched("dl_file1_run1", "download_youtube");
    const id = jobType === "process_video" ? "proc_file1_run1" : "dl_file1_run1";
    await repo.complete(id, { status: "failed", errorStatus: status, errorDetail: detail });
    await expect(
      awaitBackendJobResult({ step: mockStep(), jobId: id, jobType, alreadyCompleted: false, waitStepId: "w", loadStepId: "l", repo }),
    ).rejects.toThrow(msg);
  });

  it("timeout sem conclusão no banco -> erro de tempo limite reconhecível", async () => {
    vi.mocked(undiciFetch).mockResolvedValue(new Response("{}", { status: 202 }) as any);
    await expect(
      awaitBackendJobResult({
        step: mockStep(null),
        jobId: "proc_file1_run1",
        jobType: "process_video",
        alreadyCompleted: false,
        waitStepId: "w",
        loadStepId: "l",
        repo,
      }),
    ).rejects.toThrow(/Modal GPU processing failed: .*tempo limite/);
  });
});

describe("M1 (Adendo 1): timeout encerra o job", () => {
  let repo: InMemoryBackendJobRepository;
  beforeEach(async () => {
    vi.mocked(undiciFetch).mockReset();
    repo = new InMemoryBackendJobRepository();
    await repo.ensureDispatched("proc_file1_run1", "process_video", "user-1");
  });

  const awaitTimeout = () =>
    awaitBackendJobResult({
      step: mockStep(null),
      jobId: "proc_file1_run1",
      jobType: "process_video",
      alreadyCompleted: false,
      waitStepId: "w",
      loadStepId: "l",
      repo,
    });

  it("URL do cancel é derivada de PROCESS_VIDEO_ENDPOINT", () => {
    expect(getCancelJobEndpoint()).toBe("https://modal.run/cancel_job");
  });

  it("marca timed_out (atômico) e chama POST /cancel_job {job_id} com Bearer antes de lançar", async () => {
    vi.mocked(undiciFetch).mockResolvedValue(new Response('{"status":"accepted"}', { status: 202 }) as any);
    await expect(awaitTimeout()).rejects.toThrow(/tempo limite/);
    expect((await repo.findById("proc_file1_run1"))?.status).toBe("timed_out");
    const [url, init] = vi.mocked(undiciFetch).mock.calls[0]!;
    expect(url).toBe("https://modal.run/cancel_job");
    expect(JSON.parse((init as any).body)).toEqual({ job_id: "proc_file1_run1" });
    expect((init as any).headers.Authorization).toBe("Bearer mock-token");
  });

  it.each([
    ["rede", () => vi.mocked(undiciFetch).mockRejectedValue(new Error("ECONNREFUSED"))],
    ["HTTP 500", () => vi.mocked(undiciFetch).mockResolvedValue(new Response("x", { status: 500 }) as any)],
  ])("falha do cancel (%s) é best effort: ainda lança o timeout (reembolso segue)", async (_l, arrange) => {
    arrange();
    await expect(awaitTimeout()).rejects.toThrow(/tempo limite/);
    expect((await repo.findById("proc_file1_run1"))?.status).toBe("timed_out");
  });

  it("corrida: o callback concluiu entre a leitura e o timeout -> usa o resultado, sem cancelar", async () => {
    const origMark = repo.markTimedOut.bind(repo);
    repo.markTimedOut = async (id: string) => {
      await repo.complete(id, { status: "succeeded", result: { clips: [] } });
      return origMark(id);
    };
    await expect(awaitTimeout()).resolves.toEqual({ jobId: "proc_file1_run1", status: "succeeded" });
    expect(undiciFetch).not.toHaveBeenCalled();
  });

  it("job já timed_out (retry do step) -> lança timeout de novo", async () => {
    await repo.markTimedOut("proc_file1_run1");
    vi.mocked(undiciFetch).mockResolvedValue(new Response("{}", { status: 202 }) as any);
    await expect(awaitTimeout()).rejects.toThrow(/tempo limite/);
  });
});

describe("A1 (Adendo 1): um job do backend por usuário de cada vez", () => {
  let repo: InMemoryBackendJobRepository;
  beforeEach(() => {
    vi.mocked(undiciFetch).mockReset();
    vi.mocked(undiciFetch).mockImplementation((async (_u: unknown, init: any) =>
      accepted(JSON.parse(init.body).job_id)) as any);
    repo = new InMemoryBackendJobRepository();
  });

  const dispatchFor = (jobId: string) => () =>
    dispatchBackendJob({ jobId, jobType: "process_video", endpoint: "https://x", body: {}, userId: "user-1", repo });

  it("outro job dispatched do mesmo usuário -> busy, sem criar linha nem chamar o backend", async () => {
    await repo.ensureDispatched("dl_other_run0", "download_youtube", "user-1");
    const out = await dispatchFor("proc_file1_run1")();
    expect(out).toEqual({ jobId: "proc_file1_run1", alreadyCompleted: false, busy: true });
    expect(await repo.findById("proc_file1_run1")).toBeNull();
    expect(undiciFetch).not.toHaveBeenCalled();
  });

  it("job de OUTRO usuário não bloqueia", async () => {
    await repo.ensureDispatched("dl_other_run0", "download_youtube", "user-2");
    const out = await dispatchFor("proc_file1_run1")();
    expect(out.busy).toBeUndefined();
    expect((await repo.findById("proc_file1_run1"))?.userId).toBe("user-1");
  });

  it("job antigo (> 30 min) não segura a vaga", async () => {
    await repo.ensureDispatched("dl_old_run0", "download_youtube", "user-1");
    repo.createdAt.set("dl_old_run0", new Date(Date.now() - 31 * 60 * 1000));
    expect((await dispatchFor("proc_file1_run1")()).busy).toBeUndefined();
  });

  it("o próprio job (retry do step) não conta como ocupado", async () => {
    await repo.ensureDispatched("proc_file1_run1", "process_video", "user-1");
    const out = await dispatchFor("proc_file1_run1")();
    expect(out.busy).toBeUndefined();
  });

  it("gate: dorme 30s e reconfere com ids determinísticos por tentativa até liberar", async () => {
    await repo.ensureDispatched("dl_other_run0", "download_youtube", "user-1");
    const step = mockStep();
    let checks = 0;
    const out = await dispatchWithUserGate({
      step,
      stepId: "dispatch-gpu-job",
      dispatch: async () => {
        checks += 1;
        if (checks === 3) await repo.complete("dl_other_run0", { status: "succeeded", result: {} });
        return dispatchFor("proc_file1_run1")();
      },
    });
    expect(out).toEqual({ jobId: "proc_file1_run1", alreadyCompleted: false });
    expect(step.run.mock.calls.map((c) => c[0])).toEqual([
      "dispatch-gpu-job",
      "dispatch-gpu-job-attempt-1",
      "dispatch-gpu-job-attempt-2",
    ]);
    expect(step.sleep.mock.calls).toEqual([
      ["dispatch-gpu-job-wait-user-slot-0", USER_SLOT_WAIT],
      ["dispatch-gpu-job-wait-user-slot-1", USER_SLOT_WAIT],
    ]);
    expect(USER_SLOT_WAIT).toBe("30s");
  });

  it("gate esgotado (40 tentativas) -> erro amigável", async () => {
    await repo.ensureDispatched("dl_other_run0", "download_youtube", "user-1");
    const step = mockStep();
    await expect(
      dispatchWithUserGate({ step, stepId: "dispatch-gpu-job", dispatch: dispatchFor("proc_file1_run1") }),
    ).rejects.toThrow(USER_BUSY_MESSAGE);
    expect(USER_SLOT_MAX_ATTEMPTS).toBe(40);
    expect(step.run).toHaveBeenCalledTimes(40);
    expect(step.sleep).toHaveBeenCalledTimes(39);
    expect(USER_BUSY_MESSAGE).toBe("Você já tem um vídeo em processamento. Tente de novo quando ele terminar.");
  });

  it("gate repassa null (fonte sem download) sem dormir", async () => {
    const step = mockStep();
    expect(await dispatchWithUserGate({ step, stepId: "s", dispatch: async () => null })).toBeNull();
    expect(step.sleep).not.toHaveBeenCalled();
  });
});
