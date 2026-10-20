import { beforeEach, vi } from "vitest";
import type { BackendJobOutcome } from "~/domain/ports/backend-job-repository";
import type { PipelineStep } from "~/inngest/functions";

/**
 * Simulador do backend assíncrono para testes dos pipelines do Inngest.
 *
 * Os testes antigos descreviam o backend como uma resposta HTTP síncrona
 * (`legacyImpl(url, init)` → 200 com o JSON do resultado, ou 4xx/5xx). O
 * adaptador abaixo mantém esses cenários: quando o corpo traz `job_id`, ele
 * chama o `legacyImpl` sem o `job_id`, grava o resultado como o webhook
 * gravaria (`complete`) e responde `202 accepted`, como o backend novo.
 */
type FetchImpl = (url: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export function asyncBackendFetch(
  legacyImpl: FetchImpl,
  complete: (jobId: string, outcome: BackendJobOutcome) => Promise<unknown>,
): FetchImpl {
  return async (url, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (!body.job_id) return legacyImpl(url, init);
    const { job_id: jobId, ...rest } = body;
    const res = await legacyImpl(url, { ...init, body: JSON.stringify(rest) });
    if (res.ok) {
      await complete(jobId, { status: "succeeded", result: await res.json() });
    } else {
      await complete(jobId, {
        status: "failed",
        errorStatus: res.status,
        errorDetail: (await res.text()) || res.statusText,
      });
    }
    return new Response(JSON.stringify({ job_id: jobId, status: "accepted" }), {
      status: 202,
      headers: { "Content-Type": "application/json" },
    });
  };
}

/**
 * Mock de `db.backendJob` (Map em memória) para testes que mockam
 * `~/server/db`. Funções comuns (não `vi.fn`) para sobreviver a
 * `vi.restoreAllMocks()`; o Map é limpo antes de cada teste porque os
 * `job_id` são determinísticos (mesmo arquivo + mesmo run = mesmo job).
 * Chamar no topo do arquivo de teste.
 */
export function createBackendJobDbMock() {
  const jobs = new Map<string, Record<string, unknown>>();
  beforeEach(() => jobs.clear());
  const backendJob = {
    upsert: async ({ where, create }: { where: { id: string }; create: Record<string, unknown> }) => {
      if (!jobs.has(where.id)) {
        jobs.set(where.id, {
          result: null,
          errorStatus: null,
          errorDetail: null,
          status: "dispatched",
          createdAt: new Date(),
          ...create,
        });
      }
      return { ...jobs.get(where.id)! };
    },
    findUnique: async ({ where }: { where: { id: string } }) => {
      const job = jobs.get(where.id);
      return job ? { ...job } : null;
    },
    findFirst: async ({
      where,
    }: {
      where: { userId: string; status: string; id: { not: string }; createdAt: { gte: Date } };
    }) => {
      for (const job of jobs.values()) {
        if (
          job.userId === where.userId &&
          job.status === where.status &&
          job.id !== where.id.not &&
          (job.createdAt as Date) >= where.createdAt.gte
        ) {
          return { id: job.id };
        }
      }
      return null;
    },
    updateMany: async ({ where, data }: { where: { id: string; status: string }; data: Record<string, unknown> }) => {
      const job = jobs.get(where.id);
      if (!job || job.status !== where.status) return { count: 0 };
      jobs.set(where.id, { ...job, ...data });
      return { count: 1 };
    },
  };

  async function complete(jobId: string, outcome: BackendJobOutcome) {
    await backendJob.updateMany({
      where: { id: jobId, status: "dispatched" },
      data:
        outcome.status === "succeeded"
          ? { status: "succeeded", result: outcome.result }
          : { status: "failed", errorStatus: outcome.errorStatus, errorDetail: outcome.errorDetail },
    });
  }

  return { jobs, backendJob, complete };
}

/** `step` do Inngest mockado: `run` executa na hora; `waitForEvent` devolve o evento (padrão) ou `null` (timeout). */
export function createPipelineStepMock(
  waitResult: { data: Record<string, unknown> } | null = { data: {} },
) {
  return {
    run: vi.fn(async (_name: string, fn: () => unknown) => await fn()),
    waitForEvent: vi.fn(async () => waitResult),
    sleep: vi.fn(async () => undefined),
  } as unknown as PipelineStep & {
    run: ReturnType<typeof vi.fn>;
    waitForEvent: ReturnType<typeof vi.fn>;
    sleep: ReturnType<typeof vi.fn>;
  };
}

/**
 * Integração (banco REAL): o probe "mede" o vídeo do cenário, isto é, a
 * duração gravada no `UploadedFile` dono da chave enviada.
 */
export async function durationOfScenarioVideo(s3Key: string): Promise<number> {
  const { db } = await import("~/server/db");
  const file = await db.uploadedFile.findFirst({ where: { s3Key }, select: { durationSeconds: true } });
  return file?.durationSeconds ?? 0;
}

/** Conclusão de job no banco REAL (testes de integração), como o webhook faria. */
export async function completeBackendJobInDb(jobId: string, outcome: BackendJobOutcome) {
  const { PrismaBackendJobRepository } = await import(
    "~/infrastructure/database/repositories/prisma-backend-job.repository"
  );
  await new PrismaBackendJobRepository().complete(jobId, outcome);
}

/** Endpoints do backend, pelo nome (hífen no Modal, underscore no local_server). */
const BACKEND_TARGET_PATTERN = {
  process_video: /process[-_]video/,
  probe_video: /probe[-_]video/,
  download_youtube: /download[-_]youtube/,
  cancel_job: /cancel[-_]job/,
} as const;
export type BackendTarget = keyof typeof BACKEND_TARGET_PATTERN;

/**
 * Upload direto: o pipeline mede o arquivo (`probe_video`) antes de cobrar.
 * Este adaptador responde ao probe como o backend real faria para o vídeo
 * do cenário (`getDurationSeconds`) e repassa o resto para `impl`.
 */
export function answeringVideoProbe(
  impl: FetchImpl,
  getDurationSeconds: (s3Key: string) => number | Promise<number>,
): FetchImpl {
  return async (url, init) => {
    if (BACKEND_TARGET_PATTERN.probe_video.test(String(url))) {
      const { s3_key: s3Key } = JSON.parse(String(init?.body ?? "{}")) as { s3_key: string };
      return new Response(
        JSON.stringify({
          duration: await getDurationSeconds(s3Key),
          has_video: true,
          has_audio: true,
          width: 1920,
          height: 1080,
          format_name: "mov,mp4",
        }),
        { status: 200 },
      );
    }
    return impl(url, init);
  };
}

/** Chamadas do `fetch` mockado a um endpoint específico do backend. */
export function backendCallsTo(
  fetchMock: { mock: { calls: unknown[][] } },
  target: BackendTarget,
): Array<[string, RequestInit]> {
  return fetchMock.mock.calls
    .filter(([url]) => BACKEND_TARGET_PATTERN[target].test(String(url)))
    .map(([url, init]) => [String(url), init as RequestInit]);
}
