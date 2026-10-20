-- Clip.s3Key passa a ser único (retry de step do Inngest não pode duplicar clipes).
-- O índice não-único anterior é substituído pelo índice único.
DROP INDEX "Clip_s3Key_idx";

CREATE UNIQUE INDEX "Clip_s3Key_key" ON "Clip"("s3Key");
