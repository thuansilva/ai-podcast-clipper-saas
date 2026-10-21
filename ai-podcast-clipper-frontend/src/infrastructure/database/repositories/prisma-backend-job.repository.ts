import type { Prisma } from "@prisma/client";
import { db } from "~/server/db";
import type {
  BackendJobOutcome,
  BackendJobRecord,
  BackendJobStatus,
  BackendJobType,
  IBackendJobRepository,
} from "~/domain/ports/backend-job-repository";

type BackendJobRow = {
  id: string;
  jobType: string;
  userId: string | null;
  status: string;
  result: Prisma.JsonValue | null;
  errorStatus: number | null;
  errorDetail: string | null;
};

function toRecord(row: BackendJobRow): BackendJobRecord {
  const result =
    row.result && typeof row.result === "object" && !Array.isArray(row.result)
      ? (row.result as Record<string, unknown>)
      : null;
  return {
    id: row.id,
    jobType: row.jobType as BackendJobType,
    userId: row.userId,
    status: row.status as BackendJobStatus,
    result,
    errorStatus: row.errorStatus,
    errorDetail: row.errorDetail,
  };
}

export class PrismaBackendJobRepository implements IBackendJobRepository {
  async ensureDispatched(
    id: string,
    jobType: BackendJobType,
    userId?: string | null,
  ): Promise<BackendJobRecord> {
    const row = await db.backendJob.upsert({
      where: { id },
      create: { id, jobType, status: "dispatched", userId: userId ?? null },
      update: {},
    });
    return toRecord(row);
  }

  async hasOtherActiveJobForUser(userId: string, excludeId: string, since: Date): Promise<boolean> {
    const other = await db.backendJob.findFirst({
      where: { userId, status: "dispatched", id: { not: excludeId }, createdAt: { gte: since } },
      select: { id: true },
    });
    return other !== null;
  }

  async markTimedOut(id: string): Promise<boolean> {
    const { count } = await db.backendJob.updateMany({
      where: { id, status: "dispatched" },
      data: { status: "timed_out", completedAt: new Date() },
    });
    return count === 1;
  }

  async findById(id: string): Promise<BackendJobRecord | null> {
    const row = await db.backendJob.findUnique({ where: { id } });
    return row ? toRecord(row) : null;
  }

  async deleteByUserId(userId: string): Promise<number> {
    const { count } = await db.backendJob.deleteMany({ where: { userId } });
    return count;
  }

  async complete(id: string, outcome: BackendJobOutcome): Promise<boolean> {
    const { count } = await db.backendJob.updateMany({
      where: { id, status: "dispatched" },
      data:
        outcome.status === "succeeded"
          ? {
              status: "succeeded",
              result: outcome.result as Prisma.InputJsonValue,
              completedAt: new Date(),
            }
          : {
              status: "failed",
              errorStatus: outcome.errorStatus,
              errorDetail: outcome.errorDetail,
              completedAt: new Date(),
            },
    });
    return count === 1;
  }
}
