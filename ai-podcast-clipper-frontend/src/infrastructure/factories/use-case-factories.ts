import { PrismaUserRepository } from "../database/repositories/prisma-user.repository";
import { PrismaUploadedFileRepository } from "../database/repositories/prisma-uploaded-file.repository";
import { PrismaClipRepository } from "../database/repositories/prisma-clip.repository";
import { PrismaCreditTransactionRepository } from "../database/repositories/prisma-credit-transaction.repository";
import { PrismaSubscriptionRepository } from "../database/repositories/prisma-subscription.repository";
import { PrismaUnitOfWork } from "../database/repositories/prisma-unit-of-work";
import { StripePaymentGateway } from "../payments/stripe-payment.gateway";
import { InngestQueueGateway } from "../queue/inngest-queue.gateway";
import { createStorageGateway } from "./storage-gateway.factory";
import { PrismaBackendJobRepository } from "../database/repositories/prisma-backend-job.repository";
import { CompleteBackendJobUseCase } from "~/application/use-cases/backend-jobs/complete-backend-job.use-case";

import { HoldCreditsUseCase } from "~/application/use-cases/credits/hold-credits.use-case";
import { ConsumeCreditsUseCase } from "~/application/use-cases/credits/consume-credits.use-case";
import { RefundCreditsUseCase } from "~/application/use-cases/credits/refund-credits.use-case";
import { AddCreditsFromStripeWebhookUseCase } from "~/application/use-cases/credits/add-credits-from-stripe.use-case";
import { ProcessSubscriptionRenewalUseCase } from "~/application/use-cases/credits/process-subscription-renewal.use-case";
import { ExpireSubscriptionUseCase } from "~/application/use-cases/credits/expire-subscription.use-case";
import { ProcessSubscriptionCheckoutUseCase } from "~/application/use-cases/credits/process-subscription-checkout.use-case";
import { ProcessPaymentFailedUseCase } from "~/application/use-cases/credits/process-payment-failed.use-case";
import { ProcessChargeRefundUseCase } from "~/application/use-cases/credits/process-charge-refund.use-case";
import { ProcessChargeDisputeUseCase } from "~/application/use-cases/credits/process-charge-dispute.use-case";
import { SuspendExpiredPastDueSubscriptionsUseCase } from "~/application/use-cases/credits/suspend-expired-past-due-subscriptions.use-case";
import { ResolvePastDueGracePeriodUseCase } from "~/application/use-cases/credits/resolve-past-due-grace-period.use-case";
import { CancelUserSubscriptionUseCase } from "~/application/use-cases/credits/cancel-user-subscription.use-case";

import { GenerateUploadUrlUseCase } from "~/application/use-cases/videos/generate-upload-url.use-case";
import { ImportYouTubeVideoUseCase } from "~/application/use-cases/videos/import-youtube-video.use-case";
import { ListUserVideosUseCase } from "~/application/use-cases/videos/list-user-videos.use-case";
import { DeleteProjectUseCase } from "~/application/use-cases/delete-project.use-case";

import { RenameProjectUseCase } from "~/application/use-cases/rename-project.use-case";

import { GetClipPlayUrlUseCase } from "~/application/use-cases/clips/get-clip-play-url.use-case";
import { UpdateClipUseCase } from "~/application/use-cases/clips/update-clip.use-case";
import { DeleteClipUseCase } from "~/application/use-cases/clips/delete-clip.use-case";
import { SyncUserUseCase } from "~/application/use-cases/users/sync-user.use-case";
import { GetUserBillingDataUseCase } from "~/application/use-cases/users/get-user-billing-data.use-case";
import { DeleteUserAccountUseCase } from "~/application/use-cases/users/delete-user-account.use-case";
import { DeleteUserFilesFromStorageUseCase } from "~/application/use-cases/users/delete-user-files-from-storage.use-case";
import { AnonymizeUserAndDeleteRowsUseCase } from "~/application/use-cases/users/anonymize-user-and-delete-rows.use-case";
import { ConfirmVideoUploadUseCase } from "~/application/use-cases/videos/confirm-video-upload.use-case";
import type { IUserRepository } from "~/domain/ports/user-repository";
import type { ISubscriptionRepository } from "~/domain/ports/subscription-repository";
import type { IUploadedFileRepository } from "~/domain/ports/uploaded-file-repository";
import type { IClipRepository } from "~/domain/ports/clip-repository";

// --- Fábricas de Créditos ---
export function makeHoldCreditsUseCase(): HoldCreditsUseCase {
  return new HoldCreditsUseCase(
    new PrismaUserRepository(),
    new PrismaUploadedFileRepository(),
    new PrismaCreditTransactionRepository(),
    new PrismaUnitOfWork()
  );
}

export function makeConsumeCreditsUseCase(): ConsumeCreditsUseCase {
  return new ConsumeCreditsUseCase(
    new PrismaUserRepository(),
    new PrismaCreditTransactionRepository(),
    new PrismaUnitOfWork()
  );
}

export function makeRefundCreditsUseCase(): RefundCreditsUseCase {
  return new RefundCreditsUseCase(
    new PrismaUserRepository(),
    new PrismaUploadedFileRepository(),
    new PrismaCreditTransactionRepository(),
    new PrismaUnitOfWork()
  );
}

export function makeAddCreditsFromStripeWebhookUseCase(): AddCreditsFromStripeWebhookUseCase {
  return new AddCreditsFromStripeWebhookUseCase(new PrismaUserRepository());
}

export function makeProcessSubscriptionRenewalUseCase(): ProcessSubscriptionRenewalUseCase {
  return new ProcessSubscriptionRenewalUseCase(
    new PrismaUserRepository(),
    new PrismaCreditTransactionRepository(),
    new PrismaUnitOfWork(),
    new PrismaSubscriptionRepository()
  );
}

export function makeExpireSubscriptionUseCase(): ExpireSubscriptionUseCase {
  return new ExpireSubscriptionUseCase(
    new PrismaUserRepository(),
    new PrismaUnitOfWork(),
    new PrismaSubscriptionRepository()
  );
}

export function makeProcessSubscriptionCheckoutUseCase(): ProcessSubscriptionCheckoutUseCase {
  return new ProcessSubscriptionCheckoutUseCase(
    new PrismaUserRepository(),
    new PrismaSubscriptionRepository(),
    new PrismaCreditTransactionRepository(),
    new PrismaUnitOfWork()
  );
}

export function makeProcessPaymentFailedUseCase(): ProcessPaymentFailedUseCase {
  return new ProcessPaymentFailedUseCase(
    new PrismaUserRepository(),
    new PrismaSubscriptionRepository(),
    new PrismaUnitOfWork()
  );
}

export function makeProcessChargeRefundUseCase(): ProcessChargeRefundUseCase {
  return new ProcessChargeRefundUseCase(
    new PrismaUserRepository(),
    new PrismaSubscriptionRepository(),
    new PrismaCreditTransactionRepository(),
    new PrismaUnitOfWork()
  );
}

export function makeProcessChargeDisputeUseCase(): ProcessChargeDisputeUseCase {
  return new ProcessChargeDisputeUseCase(
    new PrismaUserRepository(),
    new PrismaSubscriptionRepository(),
    new PrismaCreditTransactionRepository(),
    new PrismaUnitOfWork()
  );
}

export function makeSuspendExpiredPastDueSubscriptionsUseCase(): SuspendExpiredPastDueSubscriptionsUseCase {
  return new SuspendExpiredPastDueSubscriptionsUseCase(
    new PrismaUserRepository(),
    new PrismaSubscriptionRepository(),
    new PrismaUnitOfWork()
  );
}

export function makeResolvePastDueGracePeriodUseCase(): ResolvePastDueGracePeriodUseCase {
  return new ResolvePastDueGracePeriodUseCase(
    new PrismaUserRepository(),
    new PrismaSubscriptionRepository(),
    new PrismaUnitOfWork()
  );
}

export function makeCancelUserSubscriptionUseCase(): CancelUserSubscriptionUseCase {
  const userRepository = new PrismaUserRepository();
  const unitOfWork = new PrismaUnitOfWork();
  const subscriptionRepository = new PrismaSubscriptionRepository();

  return new CancelUserSubscriptionUseCase(
    subscriptionRepository,
    new StripePaymentGateway(),
    new ExpireSubscriptionUseCase(
      userRepository,
      unitOfWork,
      subscriptionRepository
    )
  );
}

// --- Fábricas de Vídeos ---
export function makeGenerateUploadUrlUseCase(): GenerateUploadUrlUseCase {
  const storageGateway = createStorageGateway();
  return new GenerateUploadUrlUseCase(
    storageGateway,
    new PrismaUploadedFileRepository()
  );
}

export function makeImportYouTubeVideoUseCase(): ImportYouTubeVideoUseCase {
  return new ImportYouTubeVideoUseCase(
    new PrismaUploadedFileRepository(),
    new InngestQueueGateway()
  );
}

export function makeDeleteProjectUseCase(): DeleteProjectUseCase {
  const storageGateway = createStorageGateway();
  return new DeleteProjectUseCase(
    new PrismaUploadedFileRepository(),
    new PrismaClipRepository(),
    storageGateway
  );
}

export function makeRenameProjectUseCase(): RenameProjectUseCase {
  return new RenameProjectUseCase(new PrismaUploadedFileRepository());
}

export function makeListUserVideosUseCase(): ListUserVideosUseCase {
  return new ListUserVideosUseCase(new PrismaUploadedFileRepository());
}


// --- Fábricas de Clipes ---
export function makeGetClipPlayUrlUseCase(): GetClipPlayUrlUseCase {
  const storageGateway = createStorageGateway();
  return new GetClipPlayUrlUseCase(
    new PrismaClipRepository(),
    storageGateway
  );
}

export function makeUpdateClipUseCase(): UpdateClipUseCase {
  return new UpdateClipUseCase(new PrismaClipRepository());
}

export function makeDeleteClipUseCase(): DeleteClipUseCase {
  const storageGateway = createStorageGateway();
  return new DeleteClipUseCase(
    new PrismaClipRepository(),
    storageGateway
  );
}

// --- Fábricas de Pagamento ---
export function makeStripePaymentGateway(): StripePaymentGateway {
  return new StripePaymentGateway();
}

// --- Fábricas de Usuário ---
export function makeSyncUserUseCase(): SyncUserUseCase {
  return new SyncUserUseCase(
    new PrismaUserRepository(),
    new StripePaymentGateway()
  );
}

export function makeUserRepository(): IUserRepository {
  return new PrismaUserRepository();
}

export function makeUploadedFileRepository(): IUploadedFileRepository {
  return new PrismaUploadedFileRepository();
}

export function makeClipRepository(): IClipRepository {
  return new PrismaClipRepository();
}

export function makeSubscriptionRepository(): ISubscriptionRepository {
  return new PrismaSubscriptionRepository();
}

export function makeGetUserBillingDataUseCase(): GetUserBillingDataUseCase {
  return new GetUserBillingDataUseCase(
    new PrismaUserRepository(),
    new PrismaSubscriptionRepository()
  );
}

export function makeDeleteUserAccountUseCase(): DeleteUserAccountUseCase {
  const storageGateway = createStorageGateway();
  const userRepository = new PrismaUserRepository();
  const unitOfWork = new PrismaUnitOfWork();

  return new DeleteUserAccountUseCase(
    userRepository,
    new PrismaUploadedFileRepository(),
    new PrismaClipRepository(),
    storageGateway,
    unitOfWork,
    makeCancelUserSubscriptionUseCase(),
    new PrismaBackendJobRepository()
  );
}

/**
 * Etapa "delete-storage-files" da exclusão de conta (ver
 * `src/inngest/functions.ts::deleteUserAccount`): apaga do S3 só os
 * arquivos/clipes do usuário, sem tocar nas linhas do banco.
 */
export function makeDeleteUserFilesFromStorageUseCase(): DeleteUserFilesFromStorageUseCase {
  const storageGateway = createStorageGateway();
  return new DeleteUserFilesFromStorageUseCase(
    new PrismaUploadedFileRepository(),
    new PrismaClipRepository(),
    storageGateway
  );
}

/**
 * Etapa "anonymize-user-and-delete-rows" da exclusão de conta (ver
 * `src/inngest/functions.ts::deleteUserAccount`): remove as linhas de
 * `UploadedFile`/`Clip` e anonimiza o cadastro do `User`, na mesma
 * transação.
 */
export function makeAnonymizeUserAndDeleteRowsUseCase(): AnonymizeUserAndDeleteRowsUseCase {
  return new AnonymizeUserAndDeleteRowsUseCase(
    new PrismaUserRepository(),
    new PrismaUploadedFileRepository(),
    new PrismaClipRepository(),
    new PrismaUnitOfWork(),
    new PrismaBackendJobRepository()
  );
}

export function makeConfirmVideoUploadUseCase(): ConfirmVideoUploadUseCase {
  return new ConfirmVideoUploadUseCase(
    new PrismaUploadedFileRepository(),
    createStorageGateway(),
    new InngestQueueGateway()
  );
}

import { RetryProjectUseCase } from "~/application/use-cases/retry-project.use-case";

export function makeRetryProjectUseCase(): RetryProjectUseCase {
  return new RetryProjectUseCase(
    new PrismaUploadedFileRepository(),
    new InngestQueueGateway(),
    new PrismaClipRepository(),
    createStorageGateway()
  );
}

import { AddClipsToProjectUseCase } from "~/application/use-cases/add-clips-to-project.use-case";
import { PrismaProcessingBatchRepository } from "~/infrastructure/database/repositories/prisma-processing-batch.repository";
import type { IProcessingBatchRepository } from "~/domain/ports/processing-batch-repository";

export function makeProcessingBatchRepository(): IProcessingBatchRepository {
  return new PrismaProcessingBatchRepository();
}

export function makeAddClipsToProjectUseCase(): AddClipsToProjectUseCase {
  return new AddClipsToProjectUseCase(
    new PrismaUploadedFileRepository(),
    new PrismaClipRepository(),
    new PrismaProcessingBatchRepository(),
    new InngestQueueGateway(),
    createStorageGateway()
  );
}

export function makeCompleteBackendJobUseCase(): CompleteBackendJobUseCase {
  return new CompleteBackendJobUseCase(
    new PrismaBackendJobRepository(),
    new InngestQueueGateway()
  );
}
