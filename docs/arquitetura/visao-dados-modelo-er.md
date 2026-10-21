# Arquitetura do Banco de Dados

Este diagrama reflete a estrutura atual do seu banco de dados, configurada no `schema.prisma`.

```mermaid
erDiagram
    User ||--o| Subscription : "tem uma (1:1)"
    User ||--o{ CreditTransaction : "gera (1:N)"
    User ||--o{ UploadedFile : "faz upload (1:N)"
    User ||--o{ Clip : "possui (1:N)"
    UploadedFile ||--o{ Clip : "gera (1:N)"
    UploadedFile ||--o{ ProjectProcessingBatch : "processa em lotes (1:N)"

    User {
        String id PK
        String name
        String email UK
        DateTime emailVerified
        String password
        Int credits
        Int subscriptionCredits
        Int oneTimeCredits
        Int reservedCredits
        String stripeCustomerId UK
        String image
        String plan
    }

    Subscription {
        String id PK
        String userId FK
        String stripeSubscriptionId UK
        String stripePriceId
        String status "active, canceled, etc"
        DateTime currentPeriodStart
        DateTime currentPeriodEnd
        Boolean cancelAtPeriodEnd
        String plan "CREATOR, PRO_STUDIO"
        Int monthlyCredits
        DateTime createdAt
        DateTime updatedAt
    }

    CreditTransaction {
        String id PK
        String userId FK
        Int amount
        String type "PURCHASE, HOLD, CONSUME, REFUND"
        String description
        DateTime createdAt
    }

    UploadedFile {
        String id PK
        String userId FK
        String s3Key
        String displayName
        String sourceType "UPLOAD, YOUTUBE"
        String youtubeUrl
        Int durationSeconds
        Int sliceStartTime
        Int sliceEndTime
        Int creditsCost
        Boolean uploaded
        BigInt fileSizeBytes "upload direto: tamanho declarado (nulo em projetos do YouTube)"
        String status "queued, processing, processed..."
        String errorMessage
        String genre
        String clipModel
        String aspectRatio
        Boolean autoZoom
        String subtitlePreset
        DateTime createdAt
        DateTime updatedAt
    }

    ProjectProcessingBatch {
        String id PK
        String uploadedFileId FK
        String mode "manual, auto"
        Json rangesJson
        Json excludedRangesJson
        String s3Key
        Int creditsCost
        String status "queued, processing, processed, failed"
        String errorMessage
        DateTime createdAt
        DateTime updatedAt
    }

    Clip {
        String id PK
        String uploadedFileId FK
        String userId FK
        String s3Key "UNIQUE (2026-10-20)"
        String title
        String hook
        Float viralityScore
        String reason
        Float startTime
        Float endTime
        Float sourceStartTime "tempo no vídeo original; NULL em clipes manuais antigos do YouTube"
        Float sourceEndTime "tempo no vídeo original; NULL em clipes manuais antigos do YouTube"
        Float durationSeconds
        String subtitlePreset
        String layoutMode
        Json transcriptWords
        DateTime createdAt
        DateTime updatedAt
    }

    ProcessingOption {
        String id PK
        String type "GENRE, DURATION, ASPECT_RATIO..."
        String value
        String label
        Int order
        Boolean isActive
        Boolean isDefault
        DateTime createdAt
        DateTime updatedAt
    }

    BackendJob {
        String id PK "job_id: dl_, proc_, appdl_ ou appproc_ + id + runId"
        String jobType "process_video | download_youtube"
        String status "dispatched | succeeded | failed | timed_out"
        String userId "dono do projeto; sem FK de propósito; índice [userId, status]"
        Json result "resposta do backend; NULL até o callback ou em falha"
        Int errorStatus "status HTTP equivalente em falha"
        String errorDetail
        DateTime createdAt
        DateTime completedAt
    }
```

## Resumo das Entidades Principais

- **`User` e `Subscription`**: Gerenciam o acesso, autenticação e dados do Stripe. O sistema de créditos foi fragmentado de forma robusta (`subscriptionCredits`, `oneTimeCredits` e `reservedCredits`) para suportar a arquitetura de "hold" do processamento.
- **`CreditTransaction`**: Ledger (Livro-razão) de créditos, documentando com segurança cada pacote comprado, saldo reservado ou estornado por falha.
- **`UploadedFile`**: Representa um "Projeto/Vídeo Base", seja upado direto ou baixado do YouTube. Contém o status do processamento para gerenciar a fila do Inngest. **Upload direto (2026-10-19):** `fileSizeBytes` (`BigInt?`, migration `20261018161326_add_uploaded_file_size_bytes`) guarda o tamanho declarado em `generateUploadUrl` e é conferido com o HEAD do objeto em `confirmVideoUpload`; `uploaded` fica `false` até a confirmação. Para upload, `durationSeconds` é a duração medida pelo `probe_video` (Step 0b), nunca a do navegador. Nulo em registros anteriores à regra, que a confirmação recusa.
- **`Clip`**: Os cortes finais em formato 9:16 gerados pelo seu novo Backend GPU local, relacionados diretamente ao arquivo base que os originou e contendo métricas de *virality score* calculadas pela IA. **Chave única (2026-10-20):** `Clip.s3Key` é `@unique` (migration `20261020120000_make_clip_s3key_unique`). O índice não único `@@index([s3Key])` foi removido, porque o índice único cobre a mesma consulta. Um segundo registro com a mesma chave é rejeitado (P2002). O `createMany` usa `skipDuplicates`, então o retry de step do Inngest não duplica nem falha (RNF-IDEM-10).
- **`ProjectProcessingBatch`** (2026-10-13): um lote de "adicionar mais cortes" sobre um `UploadedFile` do YouTube já existente. Cada lote tem sua própria `s3Key`, custo e status (`queued`, `processing`, `processed`, `failed`), então uma falha nunca afeta o projeto nem os clipes de outros lotes. No máximo um lote ativo por projeto (RNF-IDEM-07). Migration `20261014015607_add_processing_batch_and_clip_source_time`.
- **Colunas `Clip.sourceStartTime` / `Clip.sourceEndTime`** (2026-10-13): tempo do clipe no vídeo original, usado para calcular os trechos já cobertos ao adicionar cortes. O `startTime`/`endTime` continua sendo o tempo no arquivo processado, que em clipes manuais de projetos do YouTube pode ser diferente. A migration só preenche as colunas quando os dois tempos já coincidem; clipes manuais antigos do YouTube ficam `NULL` (RN-PROJ-APPEND-02).
- **`BackendJob`** (2026-10-17, RNF-IDEM-09): um job assíncrono pedido ao backend (download do YouTube ou processamento na GPU). O Inngest cria a linha como `dispatched` antes de chamar o backend; o webhook `POST /api/webhooks/backend-jobs` muda para `succeeded` (com `result`) ou `failed` (com `errorStatus`/`errorDetail`) numa transição atômica; o pipeline lê o resultado daqui. Não tem relação (FK) com outras tabelas: o vínculo com o projeto ou lote está só no `id`. Migration `20261017063105_add_backend_job`. **Adendo 1 (2026-10-17):** estado terminal `timed_out` (o pipeline desistiu e estornou; callback tardio recebe 409) e coluna `userId` com índice `[userId, status]`, usada para permitir um job do backend por usuário de cada vez. `userId` não tem FK de propósito: o job não deve impedir a anonimização ou exclusão do usuário. Desde 2026-10-20 a anonimização apaga os `BackendJob` do usuário (`deleteByUserId`), porque o `result` guarda a transcrição (LGPD, RF-AUTH-06). O schema não mudou. Migration `20261017172729_add_backend_job_user_and_timeout`.
- **`ProcessingOption`**: Tabela de parametrização global (para renderizar dinamicamente estilos de legenda, modelos de IA e formatos na UI).
