import { fetch as undiciFetch } from "undici";
import { env } from "~/env";
import { injectTraceHeaders } from "~/lib/observability/tracer";
import { logger } from "~/lib/observability/logger";
import type {
  BackendJobType,
  IBackendJobRepository,
} from "~/domain/ports/backend-job-repository";
import { PrismaBackendJobRepository } from "~/infrastructure/database/repositories/prisma-backend-job.repository";
import { BACKEND_JOB_COMPLETED_EVENT } from "./backend-job-events";
import type { PipelineStep } from "./functions";

/**
 * Jobs assíncronos do backend: dispara → (função liberada) → webhook →
 * `step.waitForEvent` → lê o resultado do `BackendJob`.
 * Ver docs/historico/superpowers/specs/2026-10-17-backend-jobs-assincronos-webhook-spec.md.
 *
 * Nenhuma chamada aqui espera o trabalho terminar dentro de uma função
 * serverless: o POST só recebe o `202` de aceite.
 */

/** Teto da espera pelo callback; acima do `timeout` do Modal (600 s / 900 s). */
export const BACKEND_JOB_TIMEOUTS: Record<BackendJobType, string> = {
  download_youtube: "15m",
  process_video: "20m",
  // ffprobe por URL pré-assinada (sem baixar o arquivo); Modal `timeout=120`.
  probe_video: "5m",
};

export type BackendJobIdPrefix = "dl" | "proc" | "appdl" | "appproc" | "probe";

/**
 * A1 (Adendo 1): um job do backend por usuário de cada vez.
 * `step.waitForEvent`/`step.sleep` não ocupam vaga de concorrência do
 * Inngest, então a serialização do trabalho longo é feita aqui: o step de
 * disparo confere se o usuário já tem outro job `dispatched` recente e, se
 * tiver, o pipeline dorme e confere de novo (~20 min no total).
 */
export const USER_SLOT_MAX_ATTEMPTS = 40;
export const USER_SLOT_WAIT = "30s";
export const USER_ACTIVE_JOB_WINDOW_MS = 30 * 60 * 1000;
export const USER_BUSY_MESSAGE =
  "Você já tem um vídeo em processamento. Tente de novo quando ele terminar.";

/**
 * Deriva a URL de outro endpoint do backend a partir de `PROCESS_VIDEO_ENDPOINT`,
 * preservando o separador: o Modal publica funções com hífen no host
 * (`...-process-video.modal.run` → `...-cancel-job.modal.run`), o
 * `local_server.py` usa underscore no caminho (`/process_video` → `/cancel_job`).
 */
export function deriveBackendEndpoint(
  processVideoEndpoint: string,
  target: "cancel_job" | "download_youtube" | "probe_video",
): string {
  return processVideoEndpoint.replace(/process([-_]?)video/i, (_match, sep: string) =>
    sep === "-" ? target.replace("_", "-") : target,
  );
}

/** `POST /cancel_job` do backend, derivado de `PROCESS_VIDEO_ENDPOINT` como o `/download_youtube`. */
export function getCancelJobEndpoint(): string {
  return deriveBackendEndpoint(env.PROCESS_VIDEO_ENDPOINT, "cancel_job");
}

/**
 * `job_id` determinístico por run do Inngest: um retry do step de disparo
 * reaproveita o mesmo job (o backend responde `already_accepted`), e um
 * novo run (ex.: retry do projeto pelo usuário) gera um job novo.
 */
export function buildBackendJobId(
  prefix: BackendJobIdPrefix,
  entityId: string,
  runId: string,
): string {
  const clean = (value: string) => value.replace(/[^A-Za-z0-9_-]/g, "-");
  return `${prefix}_${clean(entityId)}_${clean(runId)}`.slice(0, 128);
}

/**
 * Prefixos estáveis das mensagens de erro: `formatFriendlyErrorMessage`
 * (`./functions`) decide o texto mostrado ao usuário a partir deles.
 */
const JOB_LABEL: Record<BackendJobType, { failure: string; timeout: string }> = {
  download_youtube: {
    failure: "YouTube download failed with HTTP",
    timeout: "YouTube download failed: download não concluído no tempo limite",
  },
  process_video: {
    failure: "Modal GPU processing failed with status",
    timeout: "Modal GPU processing failed: processamento não concluído no tempo limite",
  },
  probe_video: {
    failure: "Video probe failed with HTTP",
    timeout: "Video probe failed: análise do arquivo não concluída no tempo limite",
  },
};

function failureMessage(jobType: BackendJobType, status: number, detail: string): string {
  return `${JOB_LABEL[jobType].failure} ${status}: ${detail}`;
}

function timeoutMessage(jobType: BackendJobType): string {
  return JOB_LABEL[jobType].timeout;
}

export interface BackendJobDispatch {
  jobId: string;
  alreadyCompleted: boolean;
  /** A1: o usuário já tem outro job em andamento; nada foi criado nem enviado. */
  busy?: true;
}

/**
 * Registra o job (`dispatched`) e pede ao backend para executá-lo. Rodar
 * DENTRO de um `step.run` (memoizado e serializado por usuário pela
 * concorrência do Inngest — por isso a checagem do A1 e a criação da linha
 * ficam no MESMO step, sem janela para outro run do mesmo usuário entrar
 * entre as duas). Se o job já existe (retry do step), não passa pelo gate;
 * se já foi concluído, não chama o backend de novo.
 */
export async function dispatchBackendJob({
  jobId,
  jobType,
  endpoint,
  body,
  userId,
  repo = new PrismaBackendJobRepository(),
}: {
  jobId: string;
  jobType: BackendJobType;
  endpoint: string;
  body: Record<string, unknown>;
  userId?: string | null;
  repo?: IBackendJobRepository;
}): Promise<BackendJobDispatch> {
  const existing = await repo.findById(jobId);
  if (!existing && userId) {
    const since = new Date(Date.now() - USER_ACTIVE_JOB_WINDOW_MS);
    if (await repo.hasOtherActiveJobForUser(userId, jobId, since)) {
      return { jobId, alreadyCompleted: false, busy: true };
    }
  }

  const job = existing ?? (await repo.ensureDispatched(jobId, jobType, userId ?? null));
  if (job.status !== "dispatched") {
    return { jobId, alreadyCompleted: true };
  }

  const response = await undiciFetch(endpoint, {
    method: "POST",
    headers: injectTraceHeaders({
      "Content-Type": "application/json",
      Authorization: `Bearer ${env.AUTH_TOKEN}`,
    }),
    body: JSON.stringify({ ...body, job_id: jobId }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(
      failureMessage(jobType, response.status, errorText || response.statusText),
    );
  }
  if (response.status !== 202) {
    throw new Error(
      `${JOB_LABEL[jobType].failure.replace(/ with (HTTP|status)$/, "")}: backend respondeu ${response.status}, esperado 202 (job assíncrono)`,
    );
  }

  return { jobId, alreadyCompleted: false };
}

/**
 * A1: executa o step de disparo; se o usuário estiver ocupado, dorme
 * `USER_SLOT_WAIT` e tenta de novo, com ids de step determinísticos por
 * tentativa (`<stepId>`, `<stepId>-attempt-N`, `<stepId>-wait-user-slot-N`),
 * até `USER_SLOT_MAX_ATTEMPTS`. Esgotou → `USER_BUSY_MESSAGE`, que cai no
 * fluxo de reembolso de sempre. `null` (nada a disparar) passa direto.
 */
export async function dispatchWithUserGate<R extends BackendJobDispatch | null>({
  step,
  stepId,
  dispatch,
}: {
  step: PipelineStep;
  stepId: string;
  dispatch: () => Promise<R>;
}): Promise<R> {
  for (let attempt = 0; attempt < USER_SLOT_MAX_ATTEMPTS; attempt++) {
    const id = attempt === 0 ? stepId : `${stepId}-attempt-${attempt}`;
    const result = await step.run(id, dispatch);
    if (!result?.busy) return result;
    if (attempt < USER_SLOT_MAX_ATTEMPTS - 1) {
      await step.sleep(`${stepId}-wait-user-slot-${attempt}`, USER_SLOT_WAIT);
    }
  }
  throw new Error(USER_BUSY_MESSAGE);
}

/** M1: pede ao backend para cancelar o job. Best effort: falha só vai para o log. */
async function cancelBackendJob(jobId: string): Promise<void> {
  try {
    const response = await undiciFetch(getCancelJobEndpoint(), {
      method: "POST",
      headers: injectTraceHeaders({
        "Content-Type": "application/json",
        Authorization: `Bearer ${env.AUTH_TOKEN}`,
      }),
      body: JSON.stringify({ job_id: jobId }),
    });
    if (!response.ok) {
      logger.warn("backend job cancel failed", { jobId, status: response.status });
    }
  } catch (error) {
    logger.warn("backend job cancel failed", { jobId, error });
  }
}

export interface BackendJobAck {
  jobId: string;
  status: "succeeded";
}

/**
 * Espera o callback (`backend-job/completed` com este `jobId`) sem ocupar
 * função, e então confere o desfecho gravado pelo webhook. Ler o banco mesmo
 * quando a espera expira cobre o callback que chega antes do
 * `waitForEvent` começar. `failed` e timeout lançam as mensagens do fluxo
 * síncrono antigo, caindo no reembolso de sempre.
 *
 * LGPD: o valor devolvido pelo `step.run` fica no histórico de steps do
 * Inngest Cloud, por isso o `result` bruto do job (que pode conter a
 * transcrição) NUNCA é devolvido. Sem `project`, devolve só `{ jobId,
 * status }` e o passo que precisa do conteúdo o lê do banco com
 * `readBackendJobResult`. Com `project`, a projeção roda DENTRO do step e só
 * o que ela devolver (campos de metadados, sem transcrição) é memoizado.
 */
export async function awaitBackendJobResult<T = BackendJobAck>({
  step,
  jobId,
  jobType,
  alreadyCompleted,
  waitStepId,
  loadStepId,
  project,
  repo = new PrismaBackendJobRepository(),
}: {
  step: PipelineStep;
  jobId: string;
  jobType: BackendJobType;
  alreadyCompleted: boolean;
  waitStepId: string;
  loadStepId: string;
  project?: (result: Record<string, unknown>) => T;
  repo?: IBackendJobRepository;
}): Promise<T> {
  if (!alreadyCompleted) {
    await step.waitForEvent(waitStepId, {
      event: BACKEND_JOB_COMPLETED_EVENT,
      timeout: BACKEND_JOB_TIMEOUTS[jobType],
      if: `async.data.jobId == '${jobId}'`,
    });
  }

  return step.run(loadStepId, async () => {
    let job = await repo.findById(jobId);

    // M1: espera esgotada com o job ainda `dispatched` → encerra de vez
    // (`timed_out`, atômico) ANTES do reembolso; um callback tardio passa a
    // receber 409 e nunca grava resultado de um job já reembolsado.
    if (job?.status === "dispatched") {
      if (await repo.markTimedOut(jobId)) {
        await cancelBackendJob(jobId);
        throw new Error(timeoutMessage(jobType));
      }
      // Corrida: o callback concluiu o job entre a leitura e a transição.
      job = await repo.findById(jobId);
    }

    if (job?.status === "succeeded" && job.result) {
      return (project ? project(job.result) : { jobId, status: "succeeded" }) as T;
    }
    if (job?.status === "failed") {
      throw new Error(
        failureMessage(jobType, job.errorStatus ?? 500, job.errorDetail ?? "unknown error"),
      );
    }
    throw new Error(timeoutMessage(jobType));
  });
}

/**
 * Lê o `result` de um job concluído direto do banco. Chamar DENTRO do
 * `step.run` que consome o resultado, sem devolvê-lo do step (ver LGPD em
 * `awaitBackendJobResult`).
 */
export async function readBackendJobResult(
  jobId: string,
  repo: IBackendJobRepository = new PrismaBackendJobRepository(),
): Promise<Record<string, unknown>> {
  const job = await repo.findById(jobId);
  if (job?.status !== "succeeded" || !job.result) {
    throw new Error(`Resultado do job ${jobId} indisponível (não concluído ou removido)`);
  }
  return job.result;
}
