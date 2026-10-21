export type BackendJobType = "process_video" | "download_youtube" | "probe_video";
export type BackendJobStatus = "dispatched" | "succeeded" | "failed" | "timed_out";

export interface BackendJobRecord {
  id: string;
  jobType: BackendJobType;
  userId: string | null;
  status: BackendJobStatus;
  result: Record<string, unknown> | null;
  errorStatus: number | null;
  errorDetail: string | null;
}

export type BackendJobOutcome =
  | { status: "succeeded"; result: Record<string, unknown> }
  | { status: "failed"; errorStatus: number; errorDetail: string };

/**
 * Jobs assíncronos do backend (download do YouTube / processamento) —
 * disparados pelo Inngest e concluídos pelo webhook assinado.
 */
export interface IBackendJobRepository {
  /** Cria o job como `dispatched` se ainda não existe; devolve o estado atual (inclusive se já concluído). */
  ensureDispatched(id: string, jobType: BackendJobType, userId?: string | null): Promise<BackendJobRecord>;
  /**
   * A1 (Adendo 1): `true` se o usuário tem OUTRO job `dispatched` (≠ `excludeId`)
   * criado a partir de `since`. Jobs mais antigos que a janela não seguram a
   * vaga (job perdido não bloqueia o usuário para sempre).
   */
  hasOtherActiveJobForUser(userId: string, excludeId: string, since: Date): Promise<boolean>;
  /** M1 (Adendo 1): transição atômica `dispatched → timed_out`. `false` se já não estava `dispatched`. */
  markTimedOut(id: string): Promise<boolean>;
  findById(id: string): Promise<BackendJobRecord | null>;
  /**
   * Transição atômica `dispatched → succeeded|failed`. `false` se o job não
   * estava mais `dispatched` (callback repetido) ou não existe.
   */
  complete(id: string, outcome: BackendJobOutcome): Promise<boolean>;
  /**
   * LGPD: apaga TODOS os jobs do usuário (o `result` pode conter cópia da
   * transcrição). Devolve quantos foram removidos. Idempotente.
   */
  deleteByUserId(userId: string): Promise<number>;
}
