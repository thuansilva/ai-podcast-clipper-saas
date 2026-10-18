import { describe, it, expect, beforeEach } from "vitest";
import { CompleteBackendJobUseCase } from "~/application/use-cases/backend-jobs/complete-backend-job.use-case";
import { InMemoryBackendJobRepository } from "../../../mocks/in-memory-backend-job-repository";
import { InMemoryQueueGateway } from "../../../mocks/in-memory-queue-gateway";

describe("CompleteBackendJobUseCase", () => {
  let repo: InMemoryBackendJobRepository;
  let queue: InMemoryQueueGateway;
  let useCase: CompleteBackendJobUseCase;

  beforeEach(() => {
    repo = new InMemoryBackendJobRepository();
    queue = new InMemoryQueueGateway();
    useCase = new CompleteBackendJobUseCase(repo, queue);
  });

  it("job desconhecido -> not_found, sem evento", async () => {
    const out = await useCase.execute({
      jobId: "proc_unknown_run1",
      jobType: "process_video",
      outcome: { status: "succeeded", result: { clips: [] } },
    });
    expect(out).toBe("not_found");
    expect(queue.sentBackendJobEvents).toHaveLength(0);
  });

  it("job_type divergente -> type_mismatch, job continua dispatched", async () => {
    await repo.ensureDispatched("dl_file1_run1", "download_youtube");
    const out = await useCase.execute({
      jobId: "dl_file1_run1",
      jobType: "process_video",
      outcome: { status: "succeeded", result: { clips: [] } },
    });
    expect(out).toBe("type_mismatch");
    expect((await repo.findById("dl_file1_run1"))?.status).toBe("dispatched");
    expect(queue.sentBackendJobEvents).toHaveLength(0);
  });

  it("succeeded grava o resultado e envia evento só com ids", async () => {
    await repo.ensureDispatched("proc_file1_run1", "process_video");
    const out = await useCase.execute({
      jobId: "proc_file1_run1",
      jobType: "process_video",
      outcome: { status: "succeeded", result: { clips: [{ s3_key: "a" }] } },
    });
    expect(out).toBe("completed");
    const job = await repo.findById("proc_file1_run1");
    expect(job?.status).toBe("succeeded");
    expect(job?.result).toEqual({ clips: [{ s3_key: "a" }] });
    expect(queue.sentBackendJobEvents).toEqual([
      { jobId: "proc_file1_run1", jobType: "process_video", status: "succeeded" },
    ]);
  });

  it("failed grava status_code/detail", async () => {
    await repo.ensureDispatched("dl_file1_run1", "download_youtube");
    await useCase.execute({
      jobId: "dl_file1_run1",
      jobType: "download_youtube",
      outcome: { status: "failed", errorStatus: 404, errorDetail: "Video unavailable" },
    });
    const job = await repo.findById("dl_file1_run1");
    expect(job).toMatchObject({ status: "failed", errorStatus: 404, errorDetail: "Video unavailable", result: null });
    expect(queue.sentBackendJobEvents[0]?.status).toBe("failed");
  });

  it("callback repetido -> duplicate, não muda o resultado gravado e reenvia o evento (idempotente no Inngest)", async () => {
    await repo.ensureDispatched("proc_file1_run1", "process_video");
    await useCase.execute({
      jobId: "proc_file1_run1",
      jobType: "process_video",
      outcome: { status: "succeeded", result: { clips: [{ s3_key: "first" }] } },
    });
    const out = await useCase.execute({
      jobId: "proc_file1_run1",
      jobType: "process_video",
      outcome: { status: "failed", errorStatus: 500, errorDetail: "late duplicate" },
    });
    expect(out).toBe("duplicate");
    const job = await repo.findById("proc_file1_run1");
    expect(job?.status).toBe("succeeded");
    expect(job?.result).toEqual({ clips: [{ s3_key: "first" }] });
    // O evento reenviado carrega o status GRAVADO, nunca o do callback tardio.
    expect(queue.sentBackendJobEvents).toHaveLength(2);
    expect(queue.sentBackendJobEvents[1]).toEqual({
      jobId: "proc_file1_run1",
      jobType: "process_video",
      status: "succeeded",
    });
  });

  // M1 (Adendo 1): timeout é terminal; callback tardio não altera nada.
  it("job timed_out -> timed_out, não grava o resultado nem envia evento", async () => {
    await repo.ensureDispatched("proc_file1_run1", "process_video");
    expect(await repo.markTimedOut("proc_file1_run1")).toBe(true);
    const out = await useCase.execute({
      jobId: "proc_file1_run1",
      jobType: "process_video",
      outcome: { status: "succeeded", result: { clips: [] } },
    });
    expect(out).toBe("timed_out");
    const job = await repo.findById("proc_file1_run1");
    expect(job?.status).toBe("timed_out");
    expect(job?.result).toBeNull();
    expect(queue.sentBackendJobEvents).toHaveLength(0);
  });
});
