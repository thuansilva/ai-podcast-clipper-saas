import type {
  BackendJobOutcome,
  BackendJobRecord,
  BackendJobType,
  IBackendJobRepository,
} from "~/domain/ports/backend-job-repository";

export class InMemoryBackendJobRepository implements IBackendJobRepository {
  public jobs = new Map<string, BackendJobRecord>();

  public createdAt = new Map<string, Date>();

  async ensureDispatched(
    id: string,
    jobType: BackendJobType,
    userId: string | null = null,
  ): Promise<BackendJobRecord> {
    const existing = this.jobs.get(id);
    if (existing) return { ...existing };
    this.createdAt.set(id, new Date());
    const created: BackendJobRecord = {
      id,
      jobType,
      userId,
      status: "dispatched",
      result: null,
      errorStatus: null,
      errorDetail: null,
    };
    this.jobs.set(id, created);
    return { ...created };
  }

  async hasOtherActiveJobForUser(userId: string, excludeId: string, since: Date): Promise<boolean> {
    for (const job of this.jobs.values()) {
      if (
        job.userId === userId &&
        job.status === "dispatched" &&
        job.id !== excludeId &&
        (this.createdAt.get(job.id) ?? new Date(0)) >= since
      ) {
        return true;
      }
    }
    return false;
  }

  async markTimedOut(id: string): Promise<boolean> {
    const job = this.jobs.get(id);
    if (!job || job.status !== "dispatched") return false;
    this.jobs.set(id, { ...job, status: "timed_out" });
    return true;
  }

  async findById(id: string): Promise<BackendJobRecord | null> {
    const job = this.jobs.get(id);
    return job ? { ...job } : null;
  }

  async deleteByUserId(userId: string): Promise<number> {
    let count = 0;
    for (const [id, job] of [...this.jobs.entries()]) {
      if (job.userId === userId) {
        this.jobs.delete(id);
        this.createdAt.delete(id);
        count++;
      }
    }
    return count;
  }

  async complete(id: string, outcome: BackendJobOutcome): Promise<boolean> {
    const job = this.jobs.get(id);
    if (!job || job.status !== "dispatched") return false;
    this.jobs.set(id, {
      ...job,
      status: outcome.status,
      result: outcome.status === "succeeded" ? outcome.result : null,
      errorStatus: outcome.status === "failed" ? outcome.errorStatus : null,
      errorDetail: outcome.status === "failed" ? outcome.errorDetail : null,
    });
    return true;
  }
}
