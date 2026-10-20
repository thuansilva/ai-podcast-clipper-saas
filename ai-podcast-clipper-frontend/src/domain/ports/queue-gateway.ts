import type {
  AddClipsToProjectEventData,
  ManualCutDTO,
  ProcessingMode,
} from "~/application/dtos/video-dtos";

export interface ProcessVideoEventPayload {
  uploadedFileId: string;
  userId: string;
  preset?: string;
  mode?: ProcessingMode;
  manualCuts?: ManualCutDTO[];
  /**
   * Id idempotente do evento: o Inngest descarta um 2º envio com o mesmo id
   * (janela de 24h). Usado pela confirmação do upload direto (duplo clique,
   * retry de rede). Ausente = cada envio é um run novo (ex.: retry do projeto).
   */
  eventId?: string;
}

/** Evento `"backend-job/completed"`: só ids/status, nunca o resultado
 * (o resultado fica no `BackendJob`; transcrições não cabem num evento). */
export interface BackendJobCompletedEventPayload {
  jobId: string;
  jobType: "process_video" | "download_youtube" | "probe_video";
  status: "succeeded" | "failed";
}

export interface IQueueGateway {
  sendBackendJobCompletedEvent(
    payload: BackendJobCompletedEventPayload
  ): Promise<void>;
  sendProcessVideoEvent(payload: ProcessVideoEventPayload): Promise<void>;
  /** Evento `"append-clips-events"` — ver `AddClipsToProjectUseCase` e
   * `AddClipsToProjectEventData` para o formato exato. */
  sendAddClipsToProjectEvent(
    payload: AddClipsToProjectEventData
  ): Promise<void>;
}
