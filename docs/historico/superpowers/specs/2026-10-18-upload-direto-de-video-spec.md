# Spec: upload direto de vídeo (local com MinIO, depois AWS S3)

**Data:** 2026-10-18
**Status:** implementado em 2026-10-19 (ainda não commitado), fase local com MinIO. Aprovado pelo usuário ("primeiro local, depois um bucket tipo S3, respeitando Clean Architecture e as boas práticas do projeto"). Pendências: validação ponta a ponta com serviços reais e bucket AWS real (ver `docs/operacao/checklist-go-live.md`). Desvios entre spec e código na seção "Desvios" no fim deste documento.
**Item do checklist que fecha:** "Upload direto de vídeo continua escondido na UI e é necessário para a v1" (HIGH → Infraestrutura)

## Contexto (conferido no código em 2026-10-18)

- O campo de upload saiu da tela em 2026-10-04 (commit `8d8b083`) porque era um stub com sucesso falso.
- Continua no código e **é reaproveitado**:
  - porta `IStorageGateway` (`src/domain/ports/storage-gateway.ts`), com `S3StorageGateway` atendendo `STORAGE_PROVIDER=s3` (AWS) e `=minio` (S3-compatível);
  - `generateUploadUrl` (`src/actions/s3.ts`) → `GenerateUploadUrlUseCase` (cria o `UploadedFile` com `sourceType: "UPLOAD"` e devolve URL pré-assinada de PUT), com schema `generate-upload-url.schema.ts` (tipos de vídeo permitidos, até 2 GB) e rate limit;
  - MinIO local (`docker-compose.yml`, porta 9000) com CORS liberado para `http://localhost:3000` (`MINIO_API_CORS_ALLOW_ORIGIN`).
- Órfãos hoje (nenhuma tela chama): `TriggerVideoProcessingUseCase` e a action `processVideo` (`src/actions/generation.ts`).
- **Furo de cobrança:** num upload, `UploadedFile.durationSeconds` fica 0 e `calculateVideoCredits(0)` = 1 crédito. A duração precisa vir de medição **no servidor**, nunca do navegador.

## "Local primeiro, S3 depois"

É o mesmo código. Só muda a configuração, porque o app só conhece a porta `IStorageGateway`:

| Fase | `STORAGE_PROVIDER` | Bucket | O que muda |
|---|---|---|---|
| Local (agora) | `minio` | MinIO do `docker-compose` | nada além do `.env` local que já existe |
| Produção (depois) | `s3` | AWS S3 | CORS do bucket, política IAM mínima, ciclo de vida (`docs/operacao/aws-s3-lifecycle-rules.md`), envs do deploy |

Nenhuma camada de domínio/aplicação pode saber qual provedor está por trás.

## Fluxo

```mermaid
sequenceDiagram
    participant U as Navegador
    participant A as App (server actions)
    participant S as Storage (MinIO / S3)
    participant I as Inngest
    participant B as Backend
    U->>U: valida tipo/tamanho, lê duração e miniatura (só para exibir/estimar)
    U->>A: generateUploadUrl(nome, tipo, tamanho)
    A->>A: cria UploadedFile (UPLOAD, uploaded=false, fileSizeBytes)
    A-->>U: URL pré-assinada de PUT
    U->>S: PUT do arquivo (com progresso, cancelável)
    U->>A: confirmVideoUpload(uploadedFileId, opções do projeto)
    A->>S: HEAD do objeto (existe? tamanho == declarado?)
    A->>I: process-video-events (como o YouTube)
    I->>B: probe_video (job assíncrono, RNF-IDEM-09)
    B-->>I: webhook: duração real, tem vídeo?
    I->>I: validate-and-reserve-credits com a duração MEDIDA
    I->>B: process_video (igual a hoje)
```

## Contrato

### Backend (Python)

1. **Job novo `probe_video`** no mesmo padrão assíncrono (`core/backend_jobs.py`, `job_type: "probe_video"`, 202 + callback
   assinado, idempotência por `job_id`, `/cancel_job` vale também):
   - Pedido: `{"s3_key": "...", "job_id": "..."}` com `extra="forbid"`; `s3_key` precisa casar com o padrão de upload
     (`uploads/<userId>/<uuid>/<arquivo>`; reaproveitar/estender o padrão já usado no RNF-SEC-19 em `core/schemas.py`).
   - Execução: `ffprobe` lendo o objeto por **URL pré-assinada de GET** (método novo na porta `ObjectStorage` do backend), sem
     baixar o arquivo inteiro. Tempo máximo do ffprobe: 60 s.
   - Resultado: `{"duration": <float>, "has_video": true, "has_audio": <bool>, "width": <int>, "height": <int>,
     "format_name": "<str>"}`.
   - Falha conhecida → `JobFailure(422, "O arquivo enviado não é um vídeo válido.")` quando não há stream de vídeo, duração
     ausente/≤ 0/não finita, ou o ffprobe não reconhece o formato. Demais falhas seguem a regra do Adendo 1 (500 genérico).
   - Modal: função CPU (`cpu_image`), `timeout=120`, `max_containers=2`. Endpoint web CPU leve com a imagem padrão, como os outros.
   - Local: endpoint `/probe_video` no `local_server.py`.
2. **Executor separado para jobs de CPU no runner local**: download e probe não podem esperar atrás de um processamento de GPU
   de vários minutos. Fila de GPU continua com 1 worker; fila de CPU com 1 worker própria.
3. **`cpu_image` do Modal**: instalar o que o topo do `main.py` importa (hoje faltam `google-genai`, `anthropic`, `numpy`, `tqdm`
   — conferir de novo) ou tornar esses imports preguiçosos. Sem isso `download_youtube`, `run_download_job` e o novo
   `probe_video` quebram no Modal (item HIGH aberto no checklist).
4. **Anti-bot do YouTube como falha conhecida**: `map_download_error` reconhece "Sign in to confirm you're not a bot" e devolve
   `JobFailure(403, "O YouTube bloqueou o download deste vídeo. Envie o arquivo pelo upload.")`. (Hoje cai no 500 genérico.)

### Frontend — domínio e aplicação

1. `IStorageGateway` ganha `getObjectMetadata(key): Promise<{ sizeBytes: number; contentType?: string } | null>` (HEAD;
   `null` se não existe). Implementação em `S3StorageGateway` (vale para MinIO e S3).
2. `UploadedFile` ganha `fileSizeBytes BigInt?` (tamanho declarado em `generateUploadUrl`). Migration nova com `prisma migrate dev`.
3. `GenerateUploadUrlUseCase` grava `fileSizeBytes`.
4. **`ConfirmVideoUploadUseCase`** (substitui o órfão `TriggerVideoProcessingUseCase`, que é removido junto com a action
   `processVideo` se nada mais os usar — confirmar com grep):
   - dono do arquivo; `sourceType === "UPLOAD"`; `uploaded === false` (idempotente: se já confirmado, não reenvia evento);
   - `getObjectMetadata` → não existe: erro de domínio "O envio do arquivo não terminou. Tente de novo."; tamanho diferente do
     declarado: erro de domínio e não processa;
   - grava as opções do projeto (as mesmas do YouTube: gênero, aspect ratio, modelo, auto zoom, preset, slice OU cortes manuais,
     com as mesmas validações de `getProcessingOptions()` usadas em `src/actions/youtube.ts` — extrair o que for comum em vez de
     duplicar);
   - envia `process-video-events` e marca `uploaded: true`.
5. Server action **`confirmVideoUpload(input)`** em `src/actions/` com Zod (schema compartilhado com o YouTube para as opções),
   auth e rate limit (reaproveitar o de upload).
6. **Inngest (`processVideoHandler`)**: para `sourceType === "UPLOAD"`, antes de `validate-and-reserve-credits`, rodar
   `dispatch-video-probe` → espera (timeout `"5m"`) → ler `BackendJob`, com `dispatchWithUserGate`/`awaitBackendJobResult`
   (job id `probe_<uploadedFileId>_<runId>`). `validate-and-reserve-credits` usa a **duração medida** (grava em
   `UploadedFile.durationSeconds`) para validar plano, cortes e slice e para o hold. Nunca usar duração vinda do navegador.
7. Webhook (`/api/webhooks/backend-jobs`) e schemas: aceitar `job_type: "probe_video"` com validação do `result` (números
   finitos, `duration > 0`, `has_video === true`).
8. Append ("Adicionar cortes") continua só para YouTube (`UnsupportedAppendSourceError`), porque `uploads/` expira em 1 dia.
   Retry de projeto UPLOAD depois que o objeto expirou: falha clara "O arquivo original expirou; envie de novo." (via HEAD antes
   de reprocessar).

### Frontend — tela (`create-project-client.tsx`)

1. Alternância de origem **"Link do YouTube" | "Enviar arquivo"** (padrão: YouTube, para não mudar o fluxo de quem já usa).
2. Área de arquivo acessível: `<input type="file" accept="video/*">` com rótulo visível, arrastar e soltar opcional, operável por
   teclado, erros em `aria-describedby` + `role="alert"`.
3. Validação no navegador (só para feedback; o servidor valida de novo): tipos de `ALLOWED_VIDEO_MIME_TYPES` e até
   `MAX_VIDEO_UPLOAD_SIZE_BYTES`, importados do schema (não duplicar constantes).
4. Duração lida do `<video>` para **estimar** créditos e alimentar o Fatiador/cortes manuais, com aviso de que o valor final é
   confirmado depois da análise do arquivo.
5. Miniatura: `generateVideoThumbnail` reduzida para no máximo 480 px de largura, JPEG ~0,7, com teto de tamanho validado no
   schema (data URL). Motivo: `uploads/` expira em 1 dia, então a miniatura não pode morar lá.
6. Envio com `XMLHttpRequest` (progresso real), botão cancelar (`abort`), aviso `beforeunload` durante o envio, região
   `aria-live` com o progresso, mensagens claras para erro de rede/CORS/expiração da URL.
7. Depois do PUT: `confirmVideoUpload` e redireciona para o dashboard como no YouTube.

### Fora de escopo agora

- Upload multipart/retomável (arquivo de até 2 GB vai num PUT único; o S3 aceita até 5 GB por PUT). Registrar como melhoria.
- Configurar o bucket real da AWS: a fase de produção é só documentação/IaC até o usuário ter credenciais (ver abaixo).

## Fase de produção (S3) — depois do teste local

- `docs/operacao/aws-s3-setup.md` (novo): criar bucket, bloquear acesso público, **CORS** (origem do app, `PUT`/`GET`/`HEAD`,
  headers `content-type`), **política IAM mínima** (só os prefixos `uploads/`, `youtube/`, `clips/` do bucket), ciclo de vida
  (link para o doc existente), envs do deploy (`STORAGE_PROVIDER=s3`, sem `S3_ENDPOINT_URL`).
- Arquivos versionados prontos para aplicar: `docs/operacao/aws/s3-cors.json` e `docs/operacao/aws/iam-policy.json`.

## Testes (TDD, AGENTS.md)

Unitários e de integração em cada parte, com RED observado antes. Integração do frontend contra MinIO real quando o teste já
for marcado para isso (padrão existente de testes de storage), estruturada para servir de base a um e2e
(upload → confirmação → probe → processamento).

## Desvios entre spec e código (conferido em 2026-10-19)

1. **Validação das opções:** a spec pedia extrair o comum com o YouTube. Foi extraído para `src/application/services/project-processing-options.validator.ts`, mas a chamada fica na action `confirmVideoUpload` (`src/actions/upload.ts`), não no `ConfirmVideoUploadUseCase`. O use case assume opções já validadas.
2. **Arredondamento da duração:** a spec não dizia nada. O código arredonda a duração medida para cima ao segundo inteiro (`parseVideoProbeDuration`, `Math.ceil`), para a cobrança nunca ficar abaixo do vídeo real.
3. **Miniatura:** a spec pedia JPEG ~0,7. O código tenta 0,7, depois 0,5 e 0,3 (`THUMBNAIL_QUALITIES` em `src/lib/upload/video-file.ts`) até caber no teto do schema.
4. **Mensagem de CORS:** a spec pedia mensagem clara para CORS. Não existe. Um bloqueio de CORS no XHR chega como erro de rede, e a tela mostra "A conexão caiu durante o envio...". A diferença de mensagem não foi implementada.
5. **Integração contra MinIO:** a spec previa integração contra MinIO real quando marcada. `tests/integration/upload-direto.integration.test.ts` usa storage em memória. O MinIO real só é usado para o HEAD (`tests/integration/storage/s3-storage.minio.integration.test.ts`). O e2e ainda não existe.
6. **Teste do rate limit do Modal:** sem teste de endpoint para o `probe_video` do Modal (o local tem). Ver RNF-RL-03.
7. **Validação extra:** além do tamanho diferente, a confirmação recusa registro sem `fileSizeBytes` (legado) com `UploadSizeMismatchError`. A spec não cobria esse caso.
8. **Checksum na URL pré-assinada (bug encontrado depois da spec):** o `S3StorageGateway` só desligava o checksum automático do SDK com endpoint (MinIO). Na AWS a URL saía com `x-amz-checksum-crc32` do corpo vazio, e o PUT do navegador seria rejeitado. Corrigido com `requestChecksumCalculation: "WHEN_REQUIRED"` também sem endpoint (`src/infrastructure/storage/s3-storage.gateway.ts`). Teste: `tests/unit/infrastructure/storage/s3-storage.gateway.presign.test.ts`. Não confirmado com bucket AWS real.
9. **Envio abandonado (fora da spec):** o `UploadedFile` criado em `generateUploadUrl` fica com `uploaded = false` se o envio for cancelado. A listagem não filtra e nada apaga o registro. Registrado no checklist (MÉDIA, funcional).
10. **Comentários obsoletos:** `src/domain/schemas/manual-cut.schema.ts` e `src/domain/schemas/add-clips-to-project.schema.ts` ainda citam `process-video.schema.ts`, que foi removido. Só comentário, sem efeito no código.
