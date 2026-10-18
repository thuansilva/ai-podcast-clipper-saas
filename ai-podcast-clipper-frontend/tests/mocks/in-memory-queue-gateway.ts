import type {
  BackendJobCompletedEventPayload,
  IQueueGateway,
  ProcessVideoEventPayload,
} from "~/domain/ports/queue-gateway";
import type { AddClipsToProjectEventData } from "~/application/dtos/video-dtos";

export class InMemoryQueueGateway implements IQueueGateway {
  public sentEvents: ProcessVideoEventPayload[] = [];
  public sentAppendEvents: AddClipsToProjectEventData[] = [];
  public sentBackendJobEvents: BackendJobCompletedEventPayload[] = [];

  async sendBackendJobCompletedEvent(
    payload: BackendJobCompletedEventPayload
  ): Promise<void> {
    this.sentBackendJobEvents.push({ ...payload });
  }

  async sendProcessVideoEvent(
    payload: ProcessVideoEventPayload
  ): Promise<void> {
    this.sentEvents.push({ ...payload });
  }

  async sendAddClipsToProjectEvent(
    payload: AddClipsToProjectEventData
  ): Promise<void> {
    this.sentAppendEvents.push({ ...payload });
  }
}
