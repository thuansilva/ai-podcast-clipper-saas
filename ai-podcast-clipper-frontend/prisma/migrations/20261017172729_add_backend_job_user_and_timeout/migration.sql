-- AlterTable
ALTER TABLE "BackendJob" ADD COLUMN     "userId" TEXT;

-- CreateIndex
CREATE INDEX "BackendJob_userId_status_idx" ON "BackendJob"("userId", "status");
