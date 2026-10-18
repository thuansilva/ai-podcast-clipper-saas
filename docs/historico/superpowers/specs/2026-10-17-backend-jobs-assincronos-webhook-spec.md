# Spec: jobs assíncronos do backend com webhook de conclusão

**Data:** 2026-10-17
**Status:** aprovado pelo usuário (webhook, não polling; download e processamento juntos)
**Item do checklist que fecha:** "Step `call-modal-gpu` pode estourar o tempo limite da função da Vercel e processar o vídeo duas vezes" (HIGH → Infraestrutura)

## Problema

Hoje o Inngest chama `/download_youtube` e `/process_video` e **espera a resposta HTTP** dentro da função serverless que atende `/api/inngest`
(`undici.Agent({ headersTimeout: 0, bodyTimeout: 0 })` em `src/inngest/functions.ts`). Na Vercel Pro a função tem limite de 300 s por
padrão (máx. 800 s). Um job mais longo derruba a função, o Inngest repete o step e o backend recebe o mesmo trabalho de novo
(GPU paga em dobro, clipe duplicado). Vale para os 4 pontos de chamada: download e processamento no `processVideoHandler`, e
download e processamento no `appendClipsToProjectHandler`.

## Solução

Trocar a chamada síncrona por **dispara → webhook → continua**:

```mermaid
sequenceDiagram
    participant I as Inngest (step)
    participant DB as Postgres (BackendJob)
    participant B as Backend (Modal / local_server)
    participant W as Next /api/webhooks/backend-jobs
    I->>DB: cria BackendJob(id=job_id, status=dispatched)
    I->>B: POST /process_video {..., job_id}
    B-->>I: 202 {job_id, status: accepted}
    Note over I: step termina; função liberada
    I->>I: step.waitForEvent("backend-job/completed", jobId)
    B->>B: processa (minutos)
    B->>W: POST resultado assinado (HMAC)
    W->>DB: BackendJob dispatched → succeeded/failed (+ result/error)
    W->>I: inngest.send("backend-job/completed", {jobId})
    I->>DB: lê resultado do BackendJob
    I->>I: persiste clipes / consome créditos (como hoje)
```

## Contrato (backend e frontend implementam exatamente isto)

### 1. Pedido ao backend

- `ProcessVideoRequest` e `DownloadYouTubeRequest` (`core/schemas.py`, `extra="forbid"`) ganham o campo **obrigatório**
  `job_id: str`, validado pelo regex `^[A-Za-z0-9_-]{8,128}$`. Fora disso → 422 (antes de qualquer trabalho).
- O resto do payload não muda. `core/video_pipeline.run_video_processing_pipeline` e `core/youtube_downloader.download_youtube_to_s3`
  **não** conhecem `job_id`: a camada de endpoint/runner remove o campo antes de chamar o core.
- Continuam **síncronas** (resposta HTTP imediata, sem 202): rate limit (429), auth (401), schema (422), host do YouTube inválido
  (400, `_assert_youtube_host`). Tudo que depende de baixar/processar vira resultado assíncrono.

### 2. Resposta imediata

- `202 Accepted`, corpo `{"job_id": "<id>", "status": "accepted"}`.
- **Idempotência:** se o mesmo `job_id` já foi aceito, responder `202` com `{"job_id": "<id>", "status": "already_accepted"}` e
  **não** disparar o trabalho de novo. Modal: `modal.Dict` persistente (`job_id` → id da `FunctionCall`). `local_server.py`:
  dicionário em memória protegido por lock.

### 3. Execução

- Modal: o endpoint web vira função **CPU leve** (auth + rate limit + schema + idempotência + `.spawn()`); o trabalho roda em
  função/método separado (GPU para `process_video`, CPU para `download_youtube`), mantendo `timeout`, `max_containers`,
  `scaledown_window` atuais. A URL do endpoint pode mudar: documentar a troca de `PROCESS_VIDEO_ENDPOINT`/`YOUTUBE_DOWNLOAD_ENDPOINT`.
- `local_server.py`: fila em background com **1 worker** (uma GPU), sem bloquear a resposta.
- Lógica compartilhada (montar resultado/erro, assinar, enviar o callback com retry) fica em `core/` e é usada pelos dois runners
  (decisão de consolidação do pipeline: nada duplicado entre Modal e local).

### 4. Callback (backend → app)

- `POST {BACKEND_WEBHOOK_URL}` (URL completa, ex.: `http://localhost:3000/api/webhooks/backend-jobs`).
- Corpo JSON (UTF-8):

```json
{
  "job_id": "proc_ckxyz_01HABC...",
  "job_type": "process_video",
  "status": "succeeded",
  "result": { "...": "exatamente o JSON de ProcessVideoResponse / DownloadYouTubeResponse de hoje" },
  "error": null
}
```

  - `job_type`: `"process_video"` | `"download_youtube"`.
  - `status`: `"succeeded"` (com `result`, `error: null`) | `"failed"` (com `result: null` e
    `error: {"status_code": <int>, "detail": "<str>"}`).
  - `status_code` reproduz o HTTP que o endpoint síncrono devolvia para aquele erro (download: 404 vídeo indisponível, 403, 500;
    processamento: 422 `ManualCutExceedsVideoDurationError`, 500 genérico). `detail` = o mesmo texto de hoje.
- Header `X-Backend-Signature: t=<unix_segundos>,v1=<hex>`, com
  `hex = HMAC_SHA256(BACKEND_WEBHOOK_SECRET, f"{t}.{corpo_bruto}")` sobre os **bytes exatos** enviados.
- Retry do envio: até 3 tentativas com backoff (ex.: 1 s, 4 s, 16 s) em erro de rede ou 5xx; 4xx não repete.
- Falha inesperada no worker → callback `failed` com 500 (try/finally). Morte do container sem callback é coberta pelo timeout do
  lado do Inngest.
- Env do backend: `BACKEND_WEBHOOK_URL`, `BACKEND_WEBHOOK_SECRET`. Com `APP_ENV=production`, a URL precisa ser `https://` e não
  pode ser host local/privado (mesma regra do guard de `S3_ENDPOINT_URL`).

### 5. Rota do app: `POST /api/webhooks/backend-jobs`

1. Lê o corpo bruto; tamanho máximo 5 MB (413 acima).
2. Valida assinatura com comparação em tempo constante e janela de 300 s para `t` → 401 se inválida/expirada/ausente.
3. Valida o corpo com Zod → 400 se inválido.
4. Busca `BackendJob` por `job_id` → 404 se não existe; 409 se `job_type` diverge.
5. Transição atômica `dispatched → succeeded|failed` (`updateMany where status = "dispatched"`) gravando `result`/`error` e
   `completedAt`. Se nada foi atualizado (callback repetido), responde 200 sem efeito.
6. `inngest.send({ name: "backend-job/completed", data: { jobId, jobType, status } })` — **só o id**, nunca o resultado (o
   limite de tamanho de evento do Inngest não comporta transcrições).
7. 200 `{ "ok": true }`.

Env do app: `BACKEND_WEBHOOK_SECRET` (obrigatória, mesmo valor do backend).

### 6. Modelo novo (Prisma)

```prisma
model BackendJob {
  id          String    @id            // job_id
  jobType     String                   // "process_video" | "download_youtube"
  status      String    @default("dispatched") // dispatched | succeeded | failed
  result      Json?
  errorStatus Int?
  errorDetail String?
  createdAt   DateTime  @default(now())
  completedAt DateTime?
}
```

### 7. Inngest

- `job_id` determinístico por run, para o retry do step de disparo reaproveitar o mesmo job:
  `dl_<uploadedFileId>_<runId>`, `proc_<uploadedFileId>_<runId>`, `appdl_<batchId>_<runId>`, `appproc_<batchId>_<runId>`.
- Step de disparo: `upsert` do `BackendJob` (status `dispatched`) e POST; aceita 202; erro HTTP síncrono (400/401/422/429/5xx)
  lança o mesmo erro de hoje (mensagens preservadas para `formatFriendlyErrorMessage`).
- `step.waitForEvent(..., { event: "backend-job/completed", timeout, if: "async.data.jobId == '<job_id>'" })`.
  Timeout: `"15m"` para download (Modal `timeout=600`), `"20m"` para processamento (Modal `timeout=900`).
- Depois da espera (com ou sem evento), um step lê o `BackendJob`:
  - `succeeded` → segue com `result` exatamente como segue hoje com a resposta HTTP;
  - `failed` → lança o mesmo erro de hoje (`YouTube download failed with HTTP <status>: <detail>` /
    `Modal GPU processing failed with status <status>: <detail>`), caindo no fluxo atual de reembolso;
  - ainda `dispatched` → lança erro de timeout ("processamento não concluído no tempo limite"), caindo no reembolso.
  Ler o banco depois da espera também cobre a corrida "callback chegou antes do `waitForEvent` começar".
- O download do YouTube sai de dentro de `validate-and-reserve-credits`: vira `dispatch-youtube-download` →
  `wait-youtube-download`, e `validate-and-reserve-credits` passa a ler o resultado do `BackendJob`. Mesma ideia no append.

## Adendo 1 (2026-10-17): correções da revisão de segurança

A revisão de segurança da implementação achou regressões causadas pela troca para `waitForEvent`. Entram nesta mesma tarefa:

1. **Um job do backend por usuário de cada vez (A1).** `step.waitForEvent` não ocupa slot de concorrência do Inngest, então o
   `concurrency: { limit: 1, key: userId }` deixou de serializar o trabalho longo. Correção:
   - `BackendJob` ganha `userId String?` (com índice `@@index([userId, status])`).
   - Antes de disparar qualquer job, o step de disparo confere se o usuário já tem outro `BackendJob` em `dispatched` criado
     há menos de 30 min. Se tiver, `step.sleep("30s")` e confere de novo (ids de step determinísticos por tentativa), até
     40 tentativas (~20 min). Esgotou → erro amigável ("Você já tem um vídeo em processamento…") que cai no reembolso.
   - A checagem roda dentro do `step.run` de disparo, que continua serializado por usuário pela concorrência do Inngest. Os dois
     fluxos (process-video e append) precisam compartilhar a mesma chave de concorrência (confirmar na doc do Inngest se basta
     a mesma `key` ou se precisa de `scope: "account"`).
   - Modal: `run_download_job` ganha `max_containers` (mesmo teto de 2 do GPU).
2. **Timeout encerra o job de verdade (M1).**
   - Estado terminal novo `timed_out`: no timeout, o Inngest grava `dispatched → timed_out` (atômico) antes de reembolsar.
     Callback que chega depois recebe **409** e não altera nada.
   - Backend: o registro de idempotência guarda o id da `FunctionCall` (Modal) e expõe `POST /cancel_job {job_id}` (mesma auth
     Bearer, rate limit e regex de `job_id`; 202 sempre, idempotente). Modal: `FunctionCall.from_id(id).cancel()`. Local: job
     ainda na fila é descartado; em execução, só marca e não envia callback de sucesso.
   - O Inngest chama `/cancel_job` (best effort, falha só vai para o log) logo depois de marcar `timed_out`.
3. **Erro interno nunca chega ao usuário (M2).** No backend, só `JobFailure` conhecidas (400/403/404/422) levam o `detail`
   original. Qualquer outra falha vira `{"status_code": 500, "detail": "Erro interno no processamento (ref: <job_id>)"}`, com a
   exceção completa só no log. Vale também para os 500 síncronos de `_accept`/`_require_callback_config`. No frontend,
   `formatFriendlyErrorMessage` troca qualquer mensagem de status 5xx por um texto amigável sem detalhe técnico.
4. **`detail` truncado (M3).** O backend trunca `detail` em 2.000 caracteres em `build_failure_payload`; o schema do app
   continua aceitando até 10.000.
5. **Menores (B1–B4).**
   - Rota: lê o corpo em stream contando bytes e aborta com 413 acima do teto; `Content-Length` inválido → 400. Teto passa para
     **4 MB** (abaixo do limite de ~4,5 MB da Vercel).
   - Rota: valida `result` com Zod por `job_type` antes de gravar (download: `s3_key` no mesmo padrão do RNF-SEC-18/19,
     `duration` finito ≥ 0; processamento: `clips` como lista com `s3_key` no padrão de `clips/`). Inválido → 400.
   - Backend: `serialize_payload` com `errors="replace"`; se ainda falhar, envia payload de falha mínimo.
   - Backend: envio do callback sem seguir redirect; `BACKEND_WEBHOOK_SECRET` com mínimo de 32 caracteres (igual ao app).

Fica registrado no checklist, sem correção agora: fila do `local_server.py` sem limite e sem timeout por job (só dev, exige
Bearer e tem rate limit).

## Fora de escopo

- Polling, filas externas, cancelamento de job em andamento.
- Mudar a ordem "baixar antes de validar créditos" (melhoria separada no plano de custo do proxy).

## Dev local

- `local_server.py` alcança `http://localhost:3000`, então funciona sem túnel.
- App local + Modal na nuvem: o Modal não alcança `localhost`; usar um túnel (cloudflared/ngrok) em `BACKEND_WEBHOOK_URL`.
