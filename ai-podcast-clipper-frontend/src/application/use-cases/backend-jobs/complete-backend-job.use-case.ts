import type {
  BackendJobOutcome,
  BackendJobType,
  IBackendJobRepository,
} from "~/domain/ports/backend-job-repository";
import type { IQueueGateway } from "~/domain/ports/queue-gateway";

export type CompleteBackendJobResult =
  | "completed"
  | "duplicate"
  | "not_found"
  | "type_mismatch"
  /** M1: o pipeline já encerrou o job por timeout (e reembolsou); callback tardio não altera nada. */
  | "timed_out";

/**
 * Conclui um job do backend a partir do callback já autenticado.
 *
 * Ordem: grava o resultado (transição atômica) e SÓ DEPOIS avisa o Inngest.
 * Se o envio do evento falhar, a exceção sobe (a rota responde 5xx) e o
 * backend reenvia o callback; nesse reenvio o job já está concluído
 * (`duplicate`) e o evento é reenviado com o status GRAVADO. O Inngest
 * deduplica pelo id do evento, então reenviar é inofensivo e evita que o
 * pipeline fique parado até o timeout do `waitForEvent`.
 */
export class CompleteBackendJobUseCase {
  constructor(
    private readonly backendJobs: IBackendJobRepository,
    private readonly queue: IQueueGateway,
  ) {}

  async execute(input: {
    jobId: string;
    jobType: BackendJobType;
    outcome: BackendJobOutcome;
  }): Promise<CompleteBackendJobResult> {
    const job = await this.backendJobs.findById(input.jobId);
    if (!job) return "not_found";
    if (job.jobType !== input.jobType) return "type_mismatch";
    if (job.status === "timed_out") return "timed_out";

    const transitioned = await this.backendJobs.complete(input.jobId, input.outcome);
    const stored = transitioned ? null : await this.backendJobs.findById(input.jobId);
    // Corrida: o timeout marcou o job entre a leitura acima e a transição.
    if (stored?.status === "timed_out") return "timed_out";
    const status = transitioned ? input.outcome.status : stored?.status;

    if (status === "succeeded" || status === "failed") {
      await this.queue.sendBackendJobCompletedEvent({
        jobId: input.jobId,
        jobType: input.jobType,
        status,
      });
    }

    return transitioned ? "completed" : "duplicate";
  }
}
