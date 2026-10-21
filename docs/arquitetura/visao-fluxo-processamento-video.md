# Arquitetura do Fluxo de Processamento de Vídeo

Este documento descreve o fluxo completo de processamento de podcasts em clipes verticais, desde a importação do vídeo até a entrega dos clipes finais no S3. Ele reflete a **consolidação do pipeline** realizada para eliminar drift entre ambientes (Modal/produção e GPU local/dev).

## Visão Geral: Fluxo Ponta a Ponta

```mermaid
flowchart TD
    A["👤 Usuário importa vídeo do YouTube"] -->|Frontend| B["CreateProjectClient: gera S3 key + cria UploadedFile"]
    B -->|status: queued| C["Inngest recebe ProcessVideoEvent"]
    A2["👤 Usuário envia arquivo (upload direto, 2026-10-19)"] -->|"generateUploadUrl → PUT no storage → confirmVideoUpload (HEAD: tamanho = declarado)"| C
    
    C -->|"Step 0 (só YouTube): dispatch-youtube-download<br/>202 + webhook, espera sem ocupar função"| C2["Download concluído<br/>(resultado lido do BackendJob)"]
    C -->|"Step 0b (só UPLOAD): dispatch-video-probe<br/>probe_video: ffprobe por URL pré-assinada"| PR["Duração MEDIDA (arredondada para cima)<br/>grava UploadedFile.durationSeconds"]
    PR -->|Step 1: validate-and-reserve-credits| D
    C2 -->|Step 1: validate-and-reserve-credits| D{["Validar duração do plano (manual: soma dos cortes)<br/>mode=manual sem cortes ou corte além do vídeo: erro, sem hold<br/>Reservar créditos (HOLD)<br/>manual: preço por cortes / auto: preço por duração"]}
    D -->|Hold bem-sucedido| E["Step 2: mark-processing"]
    D -->|Insuficiente de créditos| F["❌ Status: no credits"]
    
    E -->|Status: processing| G["Step 3: dispatch-gpu-job<br/>(POST com job_id, resposta 202)"]
    G -->|"job em background (spawn no Modal / fila local)"| H["Modal (Produção) OU GPU Local (Dev)"]
    
    H --> I["core/video_pipeline.run_video_processing_pipeline(request, storage, moments_provider)"]
    I -->|"download_file(s3_key)<br/>(cópia direta se s3_key existe no disco)"| PORT
    I --> I1{"request.mode"}
    I1 -->|"auto"| A1["1. Transcrição (WhisperX)"]
    A1 --> A2["2. moments_provider.identify_moments<br/>(porta MomentsProvider)<br/>clips[:5] (clips_limit)"]
    I1 -->|"manual"| M1["1. ffprobe: duração real do vídeo"]
    M1 -->|"algum corte end > duração"| MX["HTTP 422: requisição inteira rejeitada<br/>sem transcrição e sem clipes"]
    M1 -->|"todos os cortes dentro da duração"| M2["2. Transcrição (WhisperX) só dos cortes<br/>(margem 0,5s, intervalos sobrepostos mesclados)<br/>serve às legendas"]
    M2 --> M3["Gemini PULADO<br/>clipes = manual_cuts (todos, sem limite de 5)"]
    A2 --> K["Para cada clipe"]
    M3 --> K
    K --> L["core/clip_pipeline.process_clip"]
    
    L --> M["3. Corte + Detecção de Fala Ativa"]
    M -->|FFMPEG: corta segmento| N["4. LR-ASD: detecta falante ativo"]
    N -->|OpenCV/FFMPEGCV: reframe vertical| O["5. Vertical Reframe 9:16"]
    O --> PN{"preset == NONE?<br/>(Sem Legenda)"}
    PN -->|"não: pysubs2 + FFMPEG queima legendas"| P["6. Legendas Stylizadas"]
    PN -->|"sim: desvio, pula a etapa 6"| Q
    P -->|"upload_file(clip, clips/...)"| Q["7. Upload do clipe final (clips/)"]
    Q --> PORT
    
    subgraph STORAGE["Porta ObjectStorage (core/storage/ports.py)"]
        PORT["ObjectStorage<br/>download_file / upload_file<br/>bucket fixo na config"]
    end
    
    PORT -->|"STORAGE_PROVIDER=s3 (sem S3_ENDPOINT_URL)"| AWS[("AWS S3 real")]
    PORT -->|"STORAGE_PROVIDER=s3 + S3_ENDPOINT_URL<br/>(MinIO local: inalcançável pelo Modal)"| MINIO[("MinIO localhost:9000")]
    PORT -->|"STORAGE_PROVIDER=local"| FS[("Sistema de arquivos local")]
    
    Q --> R["✅ Backend envia callback assinado<br/>POST /api/webhooks/backend-jobs<br/>BackendJob = succeeded + result"]
    R -->|"evento backend-job/completed acorda wait-gpu-job<br/>load-gpu-job-result confirma o desfecho; persist lê clips[] do banco"| S["Step 4: persist-clips-and-consume"]
    S -->|INSERT INTO Clip| T["Persiste cada clipe no banco"]
    T -->|CONSUME transaction| U["Consome créditos reservados"]
    U -->|Status: processed| V["✅ Projeto concluído com sucesso"]
    
    A2 -->|"porta MomentsProvider"| MP

    subgraph MOMENTS["Porta MomentsProvider (core/moments_port.py)"]
        MP["MomentsProvider<br/>identify_moments(transcript)"]
    end

    MP -->|"MOMENTS_PROVIDER=gemini (default)"| GEM["GeminiMomentsProvider<br/>(core/moments.py)"]
    MP -->|"MOMENTS_PROVIDER=claude"| CLA["ClaudeMomentsProvider<br/>(core/claude_moments.py)"]

    style A fill:#e1f5ff
    style V fill:#c8e6c9
    style F fill:#ffcdd2
    style H fill:#fff9c4
    style I fill:#f3e5f5
    style L fill:#f3e5f5
    style MX fill:#ffcdd2
```

## Estados do Projeto (UploadedFile)

O processamento de um vídeo passa por uma série de estados bem definidos, com suporte a retry em caso de falha:

```mermaid
stateDiagram-v2
    [*] --> queued: criação do projeto
    
    queued --> processing: Inngest enfileira + reserva créditos
    processing --> processed: pipeline conclui com sucesso
    processing --> failed: pipeline falha (erro não-crédito)
    processing --> no_credits: créditos insuficientes detectados
    
    failed --> queued: usuário clica Retry
    no_credits --> queued: usuário clica Retry (após comprar créditos)
    
    processed --> [*]
    failed --> [*]
    no_credits --> [*]
    
    note right of queued
        Aguardando Inngest disparar
        Pode ser manual (criado) ou
        retentativa de falha
    end note
    
    note right of processing
        Inngest executando:
        - validar/reservar créditos
        - chamar backend (Modal/GPU)
        - persistir clipes
        - consumir créditos
    end note
    
    note right of processed
        ✅ Clipes prontos em S3
        Créditos consumidos
        Usuário vê na Dashboard
    end note
    
    note right of failed
        ❌ Erro na transcrição,
        identificação ou
        processamento de clipes.
        Crédito é estornado (REFUND)
    end note
    
    note right of no_credits
        ❌ Créditos insuficientes
        detectados no Step 1.
        Sem tentativas automáticas;
        requer ação manual do usuário
    end note
```

## Consolidação do Pipeline: Por Que Compartilhamos `core/`?

**Antes da consolidação**, existiam duas implementações distintas:
- `main.py` (Modal/produção): tinha sua própria lógica de pipeline, patches de compatibilidade com PyTorch/torchaudio
- `local_server.py` (GPU local/dev): tinha sua própria versão da mesma lógica, com patches diferentes

Isso causava **drift**: uma mudança em um ambiente poderia não ser refletida no outro, levando a comportamentos diferentes e bugs em produção que nunca apareciam em dev.

**Depois da consolidação**, a lógica real vive em módulos compartilhados dentro de `core/`:
- `core/video_pipeline.py` — orquestração: transcrição → identificação de momentos → processamento de clipes
- `core/clip_pipeline.py` — orquestra por-clip: corte → LR-ASD → reframe vertical → legendas → S3
- `core/transcription.py`, `core/moments.py` (adapter Gemini), `core/claude_moments.py` (adapter Claude), `core/moments_port.py` e `core/moments_factory.py` (porta e seleção de provedor de momentos), `core/active_speaker_detection.py`, `core/vertical_video.py`, `core/subtitles.py` — módulos especializados

Os dois deploy wrappers são **finos**:
- `main.py` — apenas decorators Modal (`@app.function`), gerenciamento de secrets do Modal, nada de lógica
- `local_server.py` — apenas FastAPI routes + env vars locais, nada de lógica

A **única diferença** entre produção e dev agora é a camada de infra/deploy, não a lógica. Isso garante que ambos processem exatamente da mesma forma.

### Upload Direto (Status Atual)

### Upload Direto (2026-10-19)

Implementado conforme `../historico/superpowers/specs/2026-10-18-upload-direto-de-video-spec.md`. O arquivo vai do navegador direto ao storage (MinIO em dev, S3 em produção) por URL pré-assinada de PUT, sem passar pela função do Inngest. O app confere o objeto (HEAD) antes de enfileirar e o backend mede a duração antes da cobrança.

```mermaid
sequenceDiagram
    participant U as Navegador
    participant A as App (server actions)
    participant S as Storage (MinIO / S3)
    participant I as Inngest
    participant B as Backend
    U->>A: generateUploadUrl(nome, tipo, tamanho)
    A-->>U: UploadedFile (UPLOAD, uploaded=false, fileSizeBytes) + URL de PUT
    U->>S: PUT do arquivo (progresso, cancelável)
    U->>A: confirmVideoUpload(uploadedFileId, opções)
    A->>S: HEAD (existe? tamanho == declarado?)
    A->>I: process-video-events (id confirm-upload-<id>)
    I->>B: POST /probe_video (202, job probe_<id>_<run>)
    B->>S: ffprobe por URL pré-assinada de GET
    B-->>I: webhook assinado: duração medida
    I->>I: validate-and-reserve-credits com a duração MEDIDA
    I->>B: POST /process_video (fluxo normal)
```

`sourceType` continua valendo `UPLOAD | YOUTUBE`. Ver o Step 0b abaixo e a regra de "Adicionar cortes" (YouTube, ou upload direto enquanto o original existe: `uploads/` expira em 1 dia).

## Armazenamento: porta `ObjectStorage`

O pipeline não usa `boto3` diretamente: recebe um `storage: ObjectStorage` injetado (`core/storage/ports.py`, protocolo com `download_file(key, dest_path)` e `upload_file(src_path, key)`). Quem escolhe o adapter é `core/storage/factory.py::create_object_storage`, chamado por `main.py` (Modal) e `local_server.py` (GPU local).

| Variável | Default | Efeito (verificado em `core/storage/factory.py`) |
|----------|---------|-----------------------------------------------|
| `STORAGE_PROVIDER` | `s3` | `s3` → `S3ObjectStorage`; `local` → `LocalObjectStorage` (cópia de arquivo); qualquer outro valor levanta `ValueError` |
| `S3_ENDPOINT_URL` | vazio | vazio → `boto3.client("s3")` (AWS real); preenchido (ex.: MinIO) → `endpoint_url` + path-style |
| `S3_BUCKET_NAME` | `ai-podcast-clipper` | bucket único do adapter, vindo da config central (nunca do request) |

- No frontend, a mesma seleção fica em `src/infrastructure/factories/storage-gateway.factory.ts`, e com `NODE_ENV=production` um `S3_ENDPOINT_URL` de dev é recusado pelo guard `storage-endpoint-guard.ts`.
- **MinIO não é um provider separado:** é `STORAGE_PROVIDER=s3` + `S3_ENDPOINT_URL`. Ver `../operacao/minio-dev-local.md`.
- **Limitação:** o Modal roda na nuvem e não alcança `localhost:9000`. MinIO só serve ao `local_server.py` (GPU local) e ao frontend em dev.
- **Sem atalho de arquivo local (RNF-SEC-19, 2026-10-11):** `resolve_input_video_path` sempre baixa o vídeo de entrada pela porta `ObjectStorage`, em qualquer `STORAGE_PROVIDER`. O antigo ramo `os.path.exists(s3_key)` → `shutil.copy` foi removido; ele permitia ler qualquer arquivo do container (ex.: `s3_key="/etc/passwd"`).

## Identificação de Momentos: porta `MomentsProvider`

A etapa que lê a transcrição e devolve os clipes candidatos (modo `auto`) não chama um LLM diretamente. O pipeline recebe um `moments_provider: MomentsProvider` injetado. A porta é um `typing.Protocol` (`core/moments_port.py`) com `identify_moments(transcript) -> MomentsExtraction`, no mesmo padrão de `ObjectStorage`, descrito na seção anterior. Quem escolhe o adapter é `core/moments_factory.py::create_moments_provider`, chamado dentro de `load_model()` por `main.py` (Modal) e `local_server.py` (GPU local), ao lado de `self.storage = create_object_storage()`.

| Adapter | Arquivo | Como obtém os momentos |
|---------|---------|------------------------|
| `GeminiMomentsProvider` | `core/moments.py` | Gemini com Structured Outputs (`response_schema=MomentsExtraction`), delegando à função livre `identify_moments` |
| `ClaudeMomentsProvider` | `core/claude_moments.py` | Claude (Anthropic) com tool-use forçado: `tool_choice` aponta para a ferramenta `extract_viral_moments`, com `input_schema=MomentsExtraction.model_json_schema()` |

Os dois adapters usam o mesmo texto de regras (`_IDENTIFY_MOMENTS_PROMPT_TEMPLATE`, de `core/moments.py`), então as regras de duração (30-60s), não sobreposição e timestamps vindos da transcrição são as mesmas nos dois provedores.

| Variável | Default | Efeito (verificado em `core/moments_factory.py`, `core/moments.py`, `core/claude_moments.py`) |
|----------|---------|-----------------------------------------------|
| `MOMENTS_PROVIDER` | `gemini` | `gemini` → `GeminiMomentsProvider`; `claude` → `ClaudeMomentsProvider`; qualquer outro valor levanta `ValueError` (sem fallback silencioso) |
| `GEMINI_API_KEY` | — | Exigida pela factory quando `MOMENTS_PROVIDER=gemini` e nenhum `gemini_client` foi injetado |
| `GEMINI_MODEL` | `gemini-2.5-flash` | Modelo usado pelo adapter Gemini |
| `ANTHROPIC_API_KEY` | — | Exigida pela factory quando `MOMENTS_PROVIDER=claude` e nenhum `claude_client` foi injetado |
| `CLAUDE_MODEL` | `claude-sonnet-5-5` | Modelo usado pelo adapter Claude |

**Regras de comportamento:**

- **Motivo:** o Gemini ocasionalmente devolve `503 UNAVAILABLE` (sobrecarga do lado do Google) nessa etapa. O toggle existe para trocar de provedor sem reverter código.
- **Troca manual, sem failover automático:** a seleção é feita por configuração, no startup. Se o Gemini devolver 503, o pipeline não troca sozinho para o Claude; o operador altera `MOMENTS_PROVIDER` e redeploya/reinicia.
- **Chave Gemini ausente não falha no startup (no wiring atual):** `main.py` e `local_server.py` sempre constroem o cliente Gemini com fallback `dummy_key` e o injetam na factory como `gemini_client`. Como o cliente nunca é `None`, a checagem de `GEMINI_API_KEY` não dispara nos entrypoints. Uma chave Gemini ausente aparece só na primeira chamada ao Gemini.
- **Chave Claude ausente falha no startup:** o cliente Claude não é injetado pelos entrypoints, então `MOMENTS_PROVIDER=claude` sem `ANTHROPIC_API_KEY` levanta `ValueError` em `load_model()` e o processo não sobe.
- **Modo `manual` não usa provedor:** no modo manual (RF-PIPE-08) a identificação é pulada, e nenhum dos dois provedores é chamado.
- **Validação com a API real pendente:** `tests/test_claude_moments.py` usa `MagicMock` para o cliente Anthropic. Ainda não há execução documentada contra a API real da Anthropic; ver `../operacao/checklist-go-live.md` antes de usar `MOMENTS_PROVIDER=claude` em produção.

## Fluxo Detalhado por Etapa

### Step 0: Download do YouTube como job assíncrono (Inngest, só `sourceType = YOUTUBE`)

**Arquivos**: `src/inngest/functions.ts::processVideoHandler`, `src/inngest/backend-jobs.ts`

Desde 2026-10-17 (RNF-IDEM-09) o download não acontece mais dentro de `validate-and-reserve-credits`. São três steps:

1. `dispatch-youtube-download`: cria o `BackendJob` (`dl_<uploadedFileId>_<runId>`, status `dispatched`) e faz o POST em `YOUTUBE_DOWNLOAD_ENDPOINT` com o corpo de `buildYouTubeDownloadBody` + `job_id`. O backend responde `202` na hora.
2. `wait-youtube-download`: `step.waitForEvent` do evento `backend-job/completed` com este `jobId`, por até 15 min. Nenhuma função fica aberta durante a espera.
3. `load-youtube-download-result`: lê o `BackendJob` dentro do próprio step e devolve só a projeção de `parseYouTubeDownloadResult` (`s3_key`, título, duração, miniatura e remapeamentos, sem a transcrição). `succeeded` segue para o Step 1. `failed` → lança `YouTube download failed with HTTP <status>: <detail>` (mesma mensagem de antes). Ainda `dispatched` depois da espera → erro de tempo limite. Os dois erros caem no fluxo de falha de sempre.

O fluxo completo do job (202, callback assinado, idempotência) está no Step 3.

### Step 0b: Medir o arquivo enviado (`probe_video`, só `UPLOAD`, 2026-10-19)

**Arquivos**: `src/inngest/functions.ts::processVideoHandler` (`dispatch-video-probe`, `wait-video-probe`, `load-video-probe-result`), `src/inngest/functions.ts::parseVideoProbeDuration`, `src/inngest/backend-jobs.ts` (`probe_video: "5m"`), `ai-podcast-clipper-backend/core/video_probe.py::probe_video_source`

```mermaid
sequenceDiagram
    participant I as Inngest (processVideoHandler)
    participant B as Backend (probe_video)
    participant S as Storage
    participant DB as Postgres (BackendJob / UploadedFile)
    I->>DB: cria BackendJob probe_<uploadedFileId>_<runId> (dispatched)
    I->>B: POST /probe_video {s3_key, job_id} (202, sem esperar)
    B->>S: ffprobe lê o objeto por URL pré-assinada de GET (limite 60 s)
    alt arquivo é vídeo com duração > 0
        B-->>I: webhook assinado: result {duration, has_video, ...}
        I->>DB: BackendJob = succeeded; durationSeconds = ceil(duration)
    else sem stream de vídeo ou duração inválida
        B-->>I: webhook: failed 422 "O arquivo enviado não é um vídeo válido."
        I->>I: erro de processamento: sem hold, sem GPU, projeto failed com o texto
    end
```

1. `dispatch-video-probe`: só para `sourceType = UPLOAD`. Cria o `BackendJob` e faz o POST em `getVideoProbeEndpoint()` (derivado de `PROCESS_VIDEO_ENDPOINT`, trocando `process-video` por `probe-video`) com `{ s3_key }`.
2. `wait-video-probe`: `step.waitForEvent` com teto de 5 min. Nenhuma função fica aberta durante a espera.
3. `load-video-probe-result`: lê o `BackendJob` dentro do step e devolve só a duração, convertida por `parseVideoProbeDuration`: duração finita e positiva, **arredondada para cima** (a cobrança é por minuto ou fração; nunca pode ficar abaixo do vídeo real). A duração medida vai para `UploadedFile.durationSeconds` e é a única usada no Step 1. A duração do navegador e a que estava no registro nunca entram na conta.
4. Probe falha (422) → mensagem do backend mostrada ao usuário (`formatFriendlyErrorMessage`, `PROBE_CLIENT_ERROR`). Falha 5xx ou tempo limite → "Não foi possível analisar o arquivo enviado agora...". Nos dois casos o fluxo de falha de sempre roda, sem reserva de crédito.

Backend: `main.py::probe_video` (endpoint web CPU leve, imagem padrão, `timeout=60`) faz `.spawn()` de `run_probe_job` (`cpu_image`, `timeout=120`, `max_containers=2`). Local: `local_server.py::probe_video` usa a fila de CPU (`CPU_JOB_EXECUTOR`), separada da fila de GPU, para que o probe não espere um processamento de vários minutos.

### Step 1: Validar e Reservar Créditos (Inngest)

**Arquivo**: `src/inngest/functions.ts::processVideoHandler` (Step 1)

1. Busca o `UploadedFile` do banco
2. Se `sourceType === "YOUTUBE"`, usa o resultado do download, que já aconteceu antes deste step (ver "Step 0" abaixo) e foi lido do `BackendJob`
2a. Se `sourceType === "UPLOAD"`, usa a duração medida no Step 0b (nunca a do navegador)
3. Atualiza `s3Key` e `durationSeconds` no banco
4. Valida a consistência `mode` × cortes (`ManualCutsRequiredError`, `ManualCutsModeMismatchError`), sempre antes de qualquer hold
   - **Modo manual** (RN-PIPE-MANUAL-17): se algum corte tem `endTime` maior que a duração do vídeo (conhecida após o download), lança `ManualCutBeyondVideoError` (`src/domain/errors/manual-cut-beyond-video-error.ts`) antes do hold. O handler captura o erro, marca o arquivo `failed` e não relança, então o Inngest não reexecuta o passo (o projeto não usa `NonRetriableError`)
   - Calcula a duração efetiva (`computeEffectiveProcessingDuration`, `src/domain/services/processing-duration.service.ts`): manual = soma das durações dos cortes (RN-PIPE-MANUAL-16); automático = trecho do Fatiador, senão vídeo inteiro
   - Valida o limite do plano (`validateVideoDuration`) sobre a duração efetiva
   - Guard de cortes ausentes: se `mode === "manual"` e não há cortes, lança `ManualCutsRequiredError` (`src/domain/errors/manual-cuts-required-error.ts`) **antes** de qualquer hold: nenhum crédito é reservado e não há fallback silencioso para o preço automático (RN-PIPE-MANUAL-02 / D5). Se há cortes e `mode !== "manual"`, lança `ManualCutsModeMismatchError` (`src/domain/errors/manual-cuts-mode-mismatch-error.ts`), também antes do hold (RN-PIPE-MANUAL-15)
5. Calcula créditos necessários:
   - Modo **manual** (manual cuts): usa `calculateManualCutsCredits(manualCuts)`
   - Modo **auto** (clipe automático): usa duração do vídeo como base
6. **Reserva créditos** via `HoldCreditsUseCase` (cria `CreditTransaction` com `type: HOLD`)
   - Se insuficiente, lança erro → capturado no `.catch()` → status fica `"no credits"`
   - Se bem-sucedido, retorna `heldCredits` para próximas etapas

> **Gap conhecido (2026-10-09):** `mode` e `manualCuts` chegam como campos independentes. Os schemas Zod (`src/domain/schemas/import-youtube-video.schema.ts`, `src/domain/schemas/confirm-video-upload.schema.ts`, que reaproveitam `project-processing-options.schema.ts`) aceitam `mode: "auto"` junto com cortes. Nesse caso o hold usa o preço automático (lê `event.data.mode`), mas o payload para o backend deriva o modo de `manualCutsJson`/cortes presentes (`buildProcessVideoPayload`) e envia `mode: "manual"`. Ver `../operacao/checklist-go-live.md`.

> **Download parcial no modo manual (RF-INGEST-10 / RN-PIPE-MANUAL-18, 2026-10-12 — ponta do frontend concluída):** o download do Step 0 (`buildYouTubeDownloadBody` → `/download_youtube`) baixa o vídeo **inteiro** só quando não há cortes manuais. Quando `mode="manual"` e há cortes, `buildYouTubeDownloadBody` (`src/inngest/functions.ts`) envia `event.data.manualCuts` (tempos absolutos no vídeo original) como `manual_cuts` no corpo de `/download_youtube`. O backend (`core/youtube_downloader.py::download_youtube_to_s3`) baixa **só os trechos necessários** (mesclados com margem de 2s via `merge_time_ranges`, concatenados num único arquivo via `ffmpeg concat`, upload único em `s3_key`) e devolve `remapped_cuts`: os próprios cortes já com `new_start`/`new_end` convertidos para o vídeo menor. Dentro do step `validate-and-reserve-credits`, `durationSeconds` continua vindo do campo `duration` da resposta (sempre a duração do vídeo **original**, usada por `assertManualCutsWithinVideo`/`validateVideoDuration`, RN-PIPE-MANUAL-16/17, e pelo cálculo de créditos — tudo isso opera sobre os cortes **originais**, antes de qualquer remapeamento); `remapped_cuts` é guardado na reserva (`reservation.remappedManualCuts`) só para ser consumido depois. No step `dispatch-gpu-job`, o payload de `/process_video` usa os cortes **remapeados** (`new_start`/`new_end`, com `id`/`title` originais preservados na mesma ordem) em vez dos originais — o vídeo agora armazenado em `s3Key` é o arquivo concatenado menor, então enviar os tempos originais apontaria para os trechos errados. Se o modo é manual num vídeo do YouTube e o backend não devolveu `remapped_cuts` (edge case), o pipeline falha explicitamente (erro claro, nunca um fallback silencioso para os tempos originais). Uploads diretos (`sourceType !== "YOUTUBE"`) nunca passam por esse remapeamento — não há download/concat, os cortes originais já correspondem ao arquivo armazenado. Importante: `UploadedFile.manualCutsJson` (cortes **originais** digitados pelo usuário, usados pelo retry e pelas telas de edição) nunca é sobrescrito com os valores remapeados — só o `manual_cuts` do payload HTTP de `/process_video` é que passa a ser outro.

> **Correção de integridade do download parcial (2026-10-12):** o `format_spec` do yt-dlp usado em `_download_time_ranges_to_s3` (`bestvideo[height<=1080][ext=mp4]+bestaudio[ext=m4a]/best[height<=1080][ext=mp4]/best`) não restringia o protocolo do formato de vídeo. Em vídeos onde o yt-dlp escolhia um formato de vídeo **HLS** (`protocol=m3u8_native`) como "melhor", combinar isso com `download_ranges` + `force_keyframes_at_cuts=True` produzia, silenciosamente, um arquivo final **sem faixa de vídeo** (só áudio) — `ffmpeg`/yt-dlp terminavam com exit code 0, e esse arquivo quebrado só falhava muito mais adiante no pipeline, na detecção de falante ativo (LR-ASD), com uma mensagem genérica ("Tracks or scores not found") que não apontava para a causa real. Correção: `format_spec` passou a incluir `[protocol^=https]` em cada alternativa de vídeo/áudio, forçando um formato progressivo (ex. `137+140`) em vez de HLS; aplicado também em `download_youtube_to_s3` (download do vídeo inteiro) por consistência e defesa em profundidade, embora essa falha não tenha sido observada nesse caminho (só ocorre com `download_ranges`). Além disso, `_download_time_ranges_to_s3` agora valida (via `core/video_probe.py::has_video_stream`, ffprobe com `-select_streams v`) que o arquivo concatenado final tem pelo menos uma faixa de vídeo **antes** do upload — se não tiver, levanta `YouTubeDownloaderError` com mensagem explícita em vez de deixar o arquivo quebrado seguir pro resto do pipeline.

**Transações de crédito**:
- `HOLD`: reserva créditos provisórios (não deduzido ainda do saldo do usuário)
- `CONSUME`: debita os créditos reservados quando o processamento sucede
- `REFUND`: estorna créditos se o processamento falha

### Step 2: Marcar como Processing (Inngest)

**Arquivo**: `src/inngest/functions.ts::processVideoHandler` (Step 2)

Atualiza `UploadedFile.status = "processing"` no banco para refletir que o processamento começou.

### Step 3: Chamar Modal/GPU (Inngest)

**Arquivo**: `src/inngest/functions.ts::processVideoHandler` (Step 3)

Faz HTTP POST para `env.PROCESS_VIDEO_ENDPOINT` (Modal em produção OU GPU local em dev):

```json
{
  "s3_key": "uploads/user-123/video.mp4",
  "preset": "HORMOZI",  // ou outro preset de legendas
  "genre": "auto",
  "aspect_ratio": "9:16",
  "auto_zoom": true,
  "mode": "auto",  // ou "manual"
  "manual_cuts": [  // opcional, só se mode === "manual"
    { "title": "Clip 1", "start": 0, "end": 45 },
    { "title": "Clip 2", "start": 50, "end": 95 }
  ]
}
```

Ambos (Modal e GPU local) recebem esse payload. `core/schemas.py::ProcessVideoRequest` usa `extra="forbid"`: campo desconhecido gera HTTP 422 em vez de ser descartado em silêncio (RN-PIPE-MANUAL-13). `mode` tem default `"auto"` (RN-PIPE-MANUAL-14). `mode="manual"` exige `manual_cuts` não vazio, e `mode="auto"` não aceita cortes (RN-PIPE-MANUAL-02/03). `aspect_ratio`, `auto_zoom` e `genre` são aceitos, mas **ainda não têm efeito** no processamento (RN-PIPE-MANUAL-12, gap conhecido D1). `preset` de legenda é validado contra uma allowlist (`SubtitlePreset`); valor fora dela gera 422 antes de qualquer comando de shell (RN-PIPE-PRESET-01, RNF-SEC-16).

**Ordem das barreiras na entrada do backend (`/process_video` e `/download_youtube`, nos dois runners):**

```mermaid
flowchart LR
    REQ["POST do Inngest<br/>(Bearer AUTH_TOKEN)"] --> RL{"Rate limit por IP<br/>core/rate_limit.py<br/>process_video 10/min<br/>download_youtube 30/min"}
    RL -->|"acima do limite"| R429["HTTP 429 + Retry-After<br/>(sem pipeline/yt-dlp)"]
    RL -->|"dentro do limite"| AUTH{"Bearer == AUTH_TOKEN?<br/>hmac.compare_digest"}
    AUTH -->|"não"| R401["HTTP 401"]
    AUTH -->|"sim"| SCHEMA{"Schema Pydantic<br/>extra=forbid, s3_key"}
    SCHEMA -->|"inválido"| R422["HTTP 422"]
    SCHEMA -->|"válido"| RUN["Pipeline / download"]
```

O rate limit (RNF-RL-03, 2026-10-12) vem antes da comparação do token, então tentativas de adivinhar o `AUTH_TOKEN` também consomem o orçamento do IP (no Modal, requisição sem header `Authorization` é recusada pelo `HTTPBearer` antes de contar). Chave = `request.client.host` (`X-Forwarded-For` ignorado). **Limitação:** o estado é em memória — no `local_server.py` é exato; no Modal é **por container** (não compartilhado entre réplicas, zera em scale-down) e o check roda dentro do container, depois do enfileiramento — evita o trabalho caro, não o slot de GPU. A vazão sustentada de `/process_video` continua limitada pelo `max_containers=2`. O frontend hoje trata 429 como erro genérico (sem respeitar `Retry-After`). Detalhes e pendências: `docs/operacao/checklist-go-live.md` (item "Rate limiting nos endpoints do backend Python").

**Job assíncrono com webhook (2026-10-17, RNF-IDEM-09).** Antes, o step `call-modal-gpu` esperava o processamento inteiro dentro da função serverless de `/api/inngest` (`undici.Agent` sem timeout). Na Vercel essa função tem limite de duração (Pro: 300 s por padrão), então um job longo derrubava a função, o Inngest repetia o step e o Modal processava o mesmo vídeo de novo. Agora o mesmo padrão vale para os 4 pontos de chamada (download e processamento, no fluxo normal e no append): **dispara → 202 → espera o evento → lê o resultado no banco**. Spec: `../historico/superpowers/specs/2026-10-17-backend-jobs-assincronos-webhook-spec.md`.

```mermaid
sequenceDiagram
    participant I as Inngest (steps)
    participant DB as Postgres (BackendJob)
    participant B as Backend (Modal / local_server)
    participant W as /api/webhooks/backend-jobs
    I->>DB: dispatch-gpu-job: cria BackendJob (proc_id_runId, dispatched)
    I->>B: POST /process_video {..., job_id}
    B-->>I: 202 {job_id, status: accepted | already_accepted}
    Note over I: step termina, função liberada
    I->>I: wait-gpu-job: step.waitForEvent (até 20 min)
    B->>B: processa em background
    B->>W: POST resultado + X-Backend-Signature (HMAC)
    W->>DB: dispatched → succeeded/failed (result ou erro)
    W->>I: inngest.send backend-job/completed (só ids)
    I->>DB: load-gpu-job-result: confirma o desfecho (não devolve o result)
    I->>DB: persist-clips-and-consume: lê o result com readBackendJobResult
    I->>I: persist-clips-and-consume (como antes)
```

**Lado do backend** (lógica comum em `core/backend_jobs.py` e `core/job_handlers.py`, usada pelos dois runners):

- `job_id` é obrigatório no corpo (`ProcessVideoJobRequest`/`DownloadYouTubeJobRequest` em `core/schemas.py`, regex `^[A-Za-z0-9_-]{8,128}$`). O pipeline continua sem saber do `job_id`: o endpoint o remove antes de chamar o core.
- Continuam síncronos: rate limit (429), token (401), schema (422) e host do YouTube inválido (400). Se `BACKEND_WEBHOOK_URL` ou `BACKEND_WEBHOOK_SECRET` faltar, o endpoint responde 500 antes de aceitar o job, para não gastar GPU num job que não conseguiria avisar.
- Idempotência: o mesmo `job_id` responde `202 already_accepted` e não roda de novo. No Modal o registro fica num `modal.Dict` (`ai-podcast-clipper-jobs`); no `local_server.py`, num dicionário em memória com lock. Se o disparo falhar, o `job_id` é liberado para o retry.
- Execução: no Modal, o endpoint `process_video` é uma função leve, sem GPU, que faz `.spawn()` de `AiPodcastClipper.run_process_job` (GPU L40S, `timeout=900`, `max_containers=2`); `download_youtube` faz `.spawn()` de `run_download_job` (CPU, `timeout=600`). No `local_server.py`, uma fila em background com 1 worker.
- Callback: `run_job` sempre avisa o fim, inclusive em exceção inesperada (`failed` com 500). O erro leva o mesmo `status_code`/`detail` que o endpoint síncrono devolvia (download: 400/404/403/500; processamento: 422 de corte além do vídeo, 500). O envio tenta 3 vezes no total (espera de 1 s e 4 s), sem repetir resposta 4xx. Header `X-Backend-Signature: t=<unix>,v1=<hex>`, HMAC-SHA256 de `t.corpo`. Com `APP_ENV=production`, `BACKEND_WEBHOOK_URL` precisa ser `https://` público (`core/url_safety.py`, mesma regra do `S3_ENDPOINT_URL`).

**Lado do app:**

- `src/inngest/backend-jobs.ts`: `buildBackendJobId` (prefixos `dl`, `proc`, `appdl`, `appproc` + id + `runId` do Inngest, então o retry do step reaproveita o mesmo job), `dispatchBackendJob` (grava `dispatched` antes do POST; só `202` conta como aceite, qualquer outro 2xx é erro; se o job já foi concluído, não chama o backend de novo) e `awaitBackendJobResult` (espera com timeout de 15 min no download e 20 min no processamento e depois sempre lê o banco, o que cobre o callback que chega antes da espera começar). O retorno não traz o `result`: sem `project`, é só `{ jobId, status }`; com `project`, a projeção roda dentro do step. Quem precisa do conteúdo chama `readBackendJobResult` dentro do step que o consome (LGPD, ver RF-AUTH-06).
- `src/app/api/webhooks/backend-jobs/route.ts`: corpo acima de 4 MB → 413 (Adendo 1; antes 5 MB); assinatura inválida ou fora da janela de 300 s → 401 (comparação em tempo constante, `src/infrastructure/backend-jobs/backend-job-signature.ts`); corpo inválido → 400 (`src/domain/schemas/backend-job-callback.schema.ts`); job desconhecido → 404; tipo diferente → 409. A transição `dispatched → succeeded/failed` é atômica (`CompleteBackendJobUseCase`). Callback repetido não grava de novo, mas reenvia o evento com o mesmo id (`backend-job-completed-<jobId>`), que o Inngest deduplica.
- O evento carrega só ids. O resultado (clipes com transcrição) fica no `BackendJob.result`, porque não cabe no limite de tamanho de evento do Inngest. Pelo mesmo motivo de privacidade, nenhum step devolve o `result` para o histórico do Inngest: o passo que usa os clipes o lê do banco.

**Adendo 1 (2026-10-17, revisão de segurança):**

```mermaid
flowchart TD
    D["Step de disparo<br/>dispatchWithUserGate"] --> Q{"Usuário já tem BackendJob<br/>dispatched dos últimos 30 min?"}
    Q -->|não| P["POST ao backend (202)"]
    Q -->|sim| S["step.sleep 30s"] --> T{"Tentativa 40?"}
    T -->|não| D
    T -->|sim| BUSY["Erro: Você já tem um vídeo em processamento<br/>(estorno do hold, se houver)"]
    P --> W["waitForEvent (15 ou 20 min)"]
    W --> L["Lê o BackendJob"]
    L -->|succeeded| OK["segue o pipeline"]
    L -->|failed| F["erro (5xx vira texto amigável)<br/>estorno"]
    L -->|ainda dispatched| TO["dispatched → timed_out (atômico)<br/>POST /cancel_job (best effort)<br/>erro de tempo limite + estorno"]
    TO -.->|callback tardio| C409["rota responde 409, nada é gravado"]
```

- **Um job por usuário de cada vez.** `waitForEvent` e `sleep` não ocupam vaga de concorrência do Inngest, então o antigo `concurrency: { limit: 1, key: userId }` deixou de segurar o trabalho longo. Agora o step de disparo (`dispatchWithUserGate`) confere o banco antes de chamar o backend (`BackendJob.userId`, índice `[userId, status]`). `process-video` e `append-clips-to-project` dividem a mesma vaga: `PER_USER_BACKEND_JOB_CONCURRENCY` com `scope: "env"`, `key: event.data.userId`, `limit: 1` (`src/inngest/functions.ts`). No Modal, `run_download_job` também tem `max_containers=2`.
- **Timeout encerra o job.** Sem resultado no fim da espera, o step grava `timed_out` (atômico), chama `POST /cancel_job` no backend e lança o erro que leva ao estorno. O backend cancela a `FunctionCall` no Modal; no `local_server.py`, um job ainda na fila não roda e um em execução não envia callback. Cancelar um `job_id` desconhecido grava uma lápide: se o disparo atrasado chegar depois, recebe `already_accepted` e não roda. `/cancel_job` usa o mesmo token, o mesmo regex de `job_id` e um rate limit próprio (`CANCEL_JOB_RATE_LIMIT_PER_MINUTE`, padrão 30/min); responde sempre 202.
- **Erro interno não vaza.** Só falhas conhecidas (400, 403, 404, 422) levam o `detail` original. O resto vira `500` com "Erro interno no processamento (ref: <job_id>)" e a exceção completa fica só no log do backend. No app, `formatFriendlyErrorMessage` troca qualquer mensagem com status 5xx por um texto amigável. O `detail` é truncado em 2.000 caracteres. Consequência: o bloqueio anti-bot do YouTube ("Sign in to confirm you're not a bot") hoje chega como esse 500 genérico (ver item do anti-bot no checklist).
- **Limites da rota.** O corpo é lido em stream com teto de 4 MB (413), `Content-Length` inválido dá 400 e o `result` é validado por `job_type` antes de gravar (download: `s3_key` no formato do sistema e `duration` finito; processamento: clipes com `s3_key` em `clips/`). O backend não segue redirect ao enviar o callback, e `BACKEND_WEBHOOK_SECRET` precisa de 32+ caracteres nos dois lados.
- **URLs derivadas.** `/download_youtube` e `/cancel_job` são derivadas de `PROCESS_VIDEO_ENDPOINT` por `deriveBackendEndpoint`, que mantém o separador: hífen no host do Modal (`...-process-video.modal.run` → `...-cancel-job.modal.run`), underscore no caminho do `local_server.py`. Antes a troca era sempre com underscore, o que gerava URLs inexistentes no Modal.

**Não testado em ambiente real:** Inngest Cloud (vaga compartilhada entre funções, `sleep`, `waitForEvent`), Modal (`spawn`, `modal.Dict`, `cancel`) e Vercel. Os testes usam `step` simulado e um backend simulado; a assinatura foi conferida entre o código Python e o TypeScript reais.

### Fluxo Principal do Backend: `core/video_pipeline.run_video_processing_pipeline()`

**Arquivo**: `ai-podcast-clipper-backend/core/video_pipeline.py`

#### 1. Resolver Caminho do Vídeo
```python
video_path = resolve_input_video_path(s3_key, base_dir, storage)
```
- Sempre baixa via `storage.download_file(s3_key, base_dir/input.mp4)` (porta `ObjectStorage`, adapter conforme `STORAGE_PROVIDER`). Não existe mais atalho de arquivo local: um `s3_key` igual a um caminho existente no disco **não** é copiado (RNF-SEC-19)
- Antes disso, o contrato já barrou o formato: `ProcessVideoRequest.s3_key` (`core/schemas.py::PROCESS_VIDEO_S3_KEY_PATTERN`) só aceita `youtube/<uuid>/original.mp4` ou `uploads/<userId>/<uuid>/<nome>` (nome `[A-Za-z0-9._-]+`, nunca `.`/`..`). Caminho absoluto, `../`, `clips/...` ou `\n` no fim → 422 nos dois runners, antes de qualquer download/transcrição
- Se `request.mode == "manual"`: logo após resolver o caminho, `get_video_duration_seconds` (ffprobe, `core/video_probe.py`) lê a duração real e `validate_manual_cuts_against_duration` rejeita a requisição inteira (HTTP 422) se qualquer corte tiver `end` maior que essa duração (RN-PIPE-MANUAL-06). Isso acontece antes da transcrição.

#### 2. Transcrição (WhisperX)
```python
# modo auto: vídeo inteiro (o Gemini precisa da transcrição completa)
transcript_segments_json = transcriber.transcribe(base_dir, video_path, language=request.language)
transcript_segments = json.loads(transcript_segments_json)
```

**Idioma (2026-10-20, RN-PIPE-LANG-01):** `request.language` (opcional) tem precedência sobre a env `WHISPER_LANGUAGE`. Sem nenhum dos dois, `choose_transcription_language` (`core/transcription.py`) escolhe entre `pt`, `en` e o idioma detectado, nessa ordem e com os limiares da regra. A detecção (`detect_language` do faster-whisper) usa só os primeiros 30 s do áudio transcrito; no modo manual, os primeiros 30 s de cada trecho. Falha da detecção cai em `pt`. O modelo de alinhamento segue o idioma escolhido. O frontend ainda não envia `language`.

**Modo manual (RN-PIPE-MANUAL-08):** só o áudio dos cortes é transcrito. `merge_time_ranges` (`core/transcription.py`) expande cada corte em 0,5s (limitado a `[0, duração real]`) e mescla os intervalos que se sobrepõem ou se tocam, para que nenhuma palavra seja transcrita duas vezes. Para cada intervalo, `WhisperTranscriber.transcribe_range(base_dir, video_path, start, end, language=request.language)` extrai só aquele trecho com `ffmpeg -ss <start> -i <vídeo> -t <duração>` (lista de argumentos, `shell=False`, arquivo `audio_<start_ms>_<end_ms>.wav` único), roda WhisperX e soma `start` aos tempos das palavras, que continuam absolutos no vídeo original. As listas são concatenadas e ordenadas por `start`, no mesmo formato do modo auto, então `process_clip` e as legendas funcionam sem mudança (a margem só traz palavras extras que `generate_ass_subtitles` descarta por filtrar pelo intervalo do clipe). O idioma é resolvido por trecho, com a mesma regra do modo automático. Trechos muito curtos ou silenciosos têm detecção menos confiável; nesse caso vale o `pt` padrão, ou o `language` enviado na requisição.

**Melhoria planejada para o modo auto (não implementada, registrada em 2026-10-15):** hoje o modo auto baixa o vídeo inteiro e o transcreve inteiro. Como o Gemini só precisa da transcrição para escolher os momentos, a proposta é inverter a ordem do download:

```mermaid
flowchart LR
    A[yt-dlp: só áudio] --> B[WhisperX: transcrição completa]
    B --> C[Gemini: momentos]
    C --> D["yt-dlp: só os trechos (download_ranges)"]
    D --> E[process_clip por momento]
```

O passo D reaproveita `_download_time_ranges_to_s3`, que os modos manual e `slice` já usam. Ganho estimado: ~90% menos tráfego num podcast de 1h em 1080p. O "Vídeo original" do projeto (usa a `youtubeUrl`) e "Adicionar cortes" (cada lote já baixa do YouTube só os trechos/slice) não dependem do vídeo completo salvo; antes de implementar falta só conferir se algum outro fluxo, como o retry de projeto, depende dele. Item NICE em `docs/operacao/checklist-go-live.md` (Infraestrutura).

**Resultado**: lista de segmentos com estrutura (por palavra):
```json
{
  "word": "hello",
  "start": 0.5,
  "end": 1.2
}
```

**Nota**: O segmento **não inclui** `confidence` nem `speaker` neste ponto. A diarização (detecção de falante) ocorre posteriormente, em nível de clipe (via LR-ASD), não na transcrição global.

#### 3. Identificação de Momentos Virais (`MomentsProvider`: Gemini ou Claude)

Só executa no modo `auto`. No modo `manual` esta etapa é pulada e a transcrição (passo 2) continua existindo, mas só sobre os trechos dos cortes (RN-PIPE-MANUAL-08).
```python
moments_extraction = moments_provider.identify_moments(transcript_segments)
clips_to_process = moments_extraction.clips[:clips_limit]
```

**Arquivos**: `ai-podcast-clipper-backend/core/moments_port.py` (porta), `core/moments_factory.py` (seleção por `MOMENTS_PROVIDER`), e os adapters `core/moments.py::identify_moments()` (Gemini) e `core/claude_moments.py::identify_moments()` (Claude). Detalhes na seção "Identificação de Momentos: porta `MomentsProvider`" abaixo.

- Os dois adapters usam o mesmo prompt (`_IDENTIFY_MOMENTS_PROMPT_TEMPLATE`, definido em `core/moments.py`), que pede: "encontre histórias/hooks/perguntas/respostas de 30-60s". O Gemini devolve via **Structured Outputs** (`response_schema`); o Claude devolve via tool-use forçado.
- Ambos retornam `MomentsExtraction`, com lista de `ClipItem` (title, hook, virality_score, reason, start, end)
- **Nota sobre modelo**: o adapter Gemini usa `GEMINI_MODEL`, com default `gemini-2.5-flash` (`core/moments.py:48`), mas documentação/AGENTS.md mencionam "Gemini 2.5 Pro". Isso pode ser decisão de custo deliberada — confirmar com usuário se alinhado.

#### 4. Processar Cada Clipe
```python
for clip_item in clips_to_process:
    clip_result = process_clip(
        base_dir, original_video_path, s3_key,
        start_time=clip_item.start,
        end_time=clip_item.end,
        clip_index=index,
        ...
    )
    processed_clips.append(clip_result)
```

### Fluxo por Clipe: `core/clip_pipeline.process_clip()`

**Arquivo**: `ai-podcast-clipper-backend/core/clip_pipeline.py`

Para cada candidato a clipe (30-60s):

#### 1. Cortar Segmento (FFMPEG)
```bash
ffmpeg -y -i original.mp4 -ss {start_time} -t {duration} clip_segment.mp4
```

Isola apenas o segmento de interesse (ex.: 120s a 150s do vídeo original).

#### 2. Extrair Áudio para LR-ASD (FFMPEG)
```bash
ffmpeg -y -i clip_segment.mp4 -vn -acodec pcm_s16le -ar 16000 -ac 1 audio.wav
```

LR-ASD (Light-weight Relation-aware Active Speaker Detection) é um modelo que detecta quem está falando em cada frame.

#### 3. Executar LR-ASD (Columbia/Light-ASD)
```python
tracks, scores = run_active_speaker_detection(clip_name, base_dir, asd_dir="/asd")
```

**Arquivos**: `ai-podcast-clipper-backend/core/active_speaker_detection.py`, `ai-podcast-clipper-backend/core/asd_runner.py`

- Roda o modelo LR-ASD no segmento cortado (não no vídeo inteiro)
- Retorna `tracks` (rosto/região por frame) e `scores` (confiança de detecção)
- **Invocação (2026-10-11):** `run_active_speaker_detection` executa `[sys.executable, core/asd_runner.py, "Columbia_test.py", --videoName, --videoFolder, --pretrainModel]` com `cwd=asd_dir` (lista de argumentos, sem shell). O lançador `core/asd_runner.py` prepara o ambiente antes de rodar o script do submódulo `asd/` via `runpy`, sem editar o submódulo:
  - garante os pesos do detector de rostos (`asd/model/faceDetector/s3fd/sfd_face.pth`, ~90 MB), baixando pela API Python do `gdown` se faltarem. O código do vendor usava `gdown --id`, flag removida no gdown 5, e dependia do `gdown` estar no PATH;
  - restaura `np.int` (removido no NumPy 1.24/2.x), que `model/faceDetector/s3fd/box_utils.py` ainda usa.
- **Dependência fixada:** `scenedetect==0.6.7.1` no `requirements.txt`. A 0.5.x quebra com o OpenCV atual (`cv2.split` devolve tupla) e a 0.7.x removeu `scenedetect.video_manager`, que o `Columbia_test.py` importa. Teste: `tests/test_asd_scene_detection_dependency.py`.
- **Modal:** a imagem baixa o `sfd_face.pth` no build (`main.py`, `run_commands` após o `add_local_dir("asd", ...)`), para não depender do Google Drive a cada cold start; se o download do build falhar, o lançador tenta de novo em runtime.
- **Falha:** se o script não gerar `pywork/{tracks,scores}.pckl`, o `FileNotFoundError` agora informa o exit code do LR-ASD e aponta para o traceback no log do backend. Exit code ≠ 0 com os arquivos gerados não é fatal, porque o último passo do script (visualização) pode falhar depois deles.

#### 4. Reframe Vertical (FFMPEGCV)
```python
create_vertical_video(tracks, scores, pyframes_path, pyavi_path, audio_path, vertical_mp4_path)
```

**Arquivo**: `ai-podcast-clipper-backend/core/vertical_video.py`

- Usa OpenCV/FFMPEGCV (aceleração GPU) para:
  1. Extrair frames do clip
  2. Para cada frame, usar os `tracks` (detecção de falante) para calcular bbox do rosto
  3. Cropear em 9:16 centralizando o rosto
  4. Re-montar em vídeo 9:16 com áudio sync

Resultado: `video_out_vertical.mp4` (9:16, 30-60s, com rosto do falante centrado).

#### 5. Gerar Legendas Stylizadas (pysubs2 + FFMPEG)
```python
create_subtitles_with_ffmpeg(
    transcript_segments, clip_start, clip_end,
    vertical_mp4_path, output_path, preset="HORMOZI", max_words=5
)
```

**Arquivo**: `ai-podcast-clipper-backend/core/subtitles.py`

- Filtra transcrição para o range [clip_start, clip_end]
- Agrupa palavras em linhas (max 5 palavras)
- Aplica estilo de legenda (cores, fontes, posição) conforme `preset`
- Queima legendas no vídeo com FFMPEG overlay

Resultado: `video_with_subtitles.mp4` (9:16 + legendas).

> **Desvio: preset `NONE` ("Sem Legenda", 2026-10-13).** `process_clip` (`core/clip_pipeline.py`) não chama `create_subtitles_with_ffmpeg` quando `preset.strip().upper() == "NONE"`: a etapa 5 e a etapa 6 (queima) são puladas e o upload da etapa 7 envia o vídeo vertical da etapa 4, sem legenda. `get_preset_style("NONE")` levanta `ValueError`, então nenhum caminho cai silenciosamente para HORMOZI. Teste: `tests/test_clip_pipeline.py::TestNonePresetSkipsSubtitleBurn`.
>
> **Fontes dos presets (2026-10-13):** cada preset usa uma família definida em `core/fonts.py::PRESET_FONT_FAMILIES`. A imagem Modal (`main.py`) instala no build todos os arquivos de `FONT_FILE_DOWNLOADS`; a GPU local (`local_server.py`) precisa de `scripts/install-fonts.sh` uma vez por máquina. Fonte ausente não gera erro (fontconfig substitui), por isso o contrato é coberto por `tests/test_font_contract.py`.

#### 6. Upload para S3
```python
s3_client.upload_file(str(subtitle_output_path), s3_bucket, output_s3_key)
```

**Arquivo**: `ai-podcast-clipper-backend/core/s3_paths.py`

```python
def compute_clip_output_s3_key(source_s3_key: str, clip_name: str, run_id: str) -> str:
    # Ex.: "uploads/user-123/<uuid>/video.mp4" + "clip_0" + run_id "3f9a1c2b7d4e8a0f5c6b1d2e3f4a5b6c"
    # → "clips/user-123/<uuid>/clip_0_3f9a1c2b7d4e8a0f5c6b1d2e3f4a5b6c.mp4"
```

`run_id` (UUID4 completo, 32 hex, `new_clip_run_id()` em `core/clip_pipeline.py`) é novo a cada clipe renderizado (2026-10-20; antes eram 12 hex). Sem ele, "Adicionar cortes" num projeto de upload, que usa o mesmo original em todo lote, gravava o `clip_0` de cada lote na mesma chave e sobrescrevia os clipes anteriores. O frontend aceita o formato (`CLIP_S3_KEY_PATTERN` em `src/domain/schemas/backend-job-callback.schema.ts`). No banco, `Clip.s3Key` é `@unique` (RN-PIPE-CLIPKEY-01): um segundo clipe com a mesma chave é rejeitado, e o retry do Inngest não duplica linhas.

#### 7. Retornar Metadados
```python
clip_metadata = {
    "s3_key": output_s3_key,
    "title": clip_item.title,
    "hook": clip_item.hook,
    "virality_score": clip_item.virality_score,
    "reason": clip_item.reason,
    "start": start_time,
    "end": end_time,
    "duration": duration,
    "preset": preset,
    "words": extract_clip_words(transcript_segments, start_time, end_time),
}
```

`words` (RF-PIPE-15) é a transcrição do clipe: lista de `{word, start, end}` com tempos **relativos ao início do clipe** (o vídeo do clipe começa em 0; limitados a `[0, duração]`), selecionada pelo mesmo critério das legendas (`generate_ass_subtitles`). Vale para os dois modos; sem fala vira `[]`. No modo manual, a base são as palavras de `transcribe_range` (só os cortes, com margem de 0,5s). Os campos `hook`/`virality_score`/`reason` são `None` no modo manual.

---

### Step 4: Persistir Clipes e Consumir Créditos (Inngest)

**Arquivo**: `src/inngest/functions.ts::processVideoHandler` (Step 4)

O step `persist-clips-and-consume` lê o `ModalProcessVideoResponse` do `BackendJob.result` com `readBackendJobResult` (gravado pelo webhook; antes vinha na resposta HTTP do Modal). O step `load-gpu-job-result` só confirma o desfecho e não devolve o `result`:
```typescript
{
  success: true,
  file_id: "uploads/user-123/video.mp4",
  clips: [
    {
      s3_key: "clips/user-123/<uuid>/clip_0_3f9a1c2b7d4e8a0f5c6b1d2e3f4a5b6c.mp4",
      title: "The Secret...",
      hook: "You won't believe this...",
      virality_score: 8.5,
      reason: "Compelling hook + revelation",
      start: 120,
      end: 155,
      ...
    },
    ...
  ]
}
```

1. Para cada clipe no response:
   - Cria `Clip` row no banco com metadados
   - Mapeia campo `s3_key` (snake_case) → `s3Key` (camelCase) conforme Prisma
   - Armazena `words` do clipe em `Clip.transcriptWords` (tempos relativos ao clipe; consumido por `clip-editor-modal` e `clip-details-modal`)
   - Grava `Clip.sourceStartTime`/`sourceEndTime` (tempo no vídeo ORIGINAL, pré-requisito do "adicionar cortes") via `resolveClipSourceRange` (`src/domain/services/clip-source-range.service.ts`): YouTube com cortes manuais casa o clipe com `remappedManualCuts` pelo par `new_start`/`new_end` (tolerância 0,5 s); upload direto e YouTube automático (vídeo inteiro baixado) usam `start`/`end` direto. Sem correspondência, grava `null` (nunca inventa). _Bugfix 2026-10-14: antes este passo não gravava esses campos — projetos com cortes manuais criados após a migration `20261014015607` ficavam bloqueados como "legados"; reparados pela migration `20261014180000_backfill_manual_cut_clip_source_time`._

2. Chama `ConsumeCreditsUseCase`:
   - Cria `CreditTransaction` com `type: CONSUME`
   - Deduz créditos do saldo do usuário (converte `reservedCredits` → `subscriptionCredits`/`oneTimeCredits`)

3. Atualiza `UploadedFile.status = "processed"`

4. Retorna sucesso

## Fluxo de Falha e Retry

### Falha Durante o Processamento

Se qualquer etapa falha (ex.: erro de GPU, Gemini timeout, S3 upload):

1. Inngest captura a exceção no `.catch()` do `processVideoHandler`
2. Formata mensagem amigável (`formatFriendlyErrorMessage`)
3. **Tenta estornar créditos** via `RefundCreditsUseCase`:
   - Remove da `reservedCredits`
   - Cria `CreditTransaction` com `type: REFUND`
4. Atualiza `UploadedFile`:
   - `status = "failed"` (ou `"no credits"` se foi falha de crédito)
   - `errorMessage = "...mensagem amigável..."`

O callback `failed` do backend e o tempo limite sem callback (15 min no download, 20 min no processamento) entram neste mesmo caminho: o step que lê o `BackendJob` lança o erro e o `catch` estorna.

Se o `processVideo` Inngest falhar após retries (padrão: 1 retry), o hook `onFailure` tenta estornar créditos novamente.

**Arquivo**: `src/inngest/functions.ts::processVideo` → `onFailure` hook

### Retry Manual do Usuário

Usuário clica **"Reprocessar"** na Dashboard:

**Arquivo**: `src/application/use-cases/retry-project.use-case.ts`

1. Valida que projeto existe e pertence ao usuário
1a. Projeto de upload direto (2026-10-19): HEAD em `uploads/`. Se o arquivo original expirou (prefixo expira em 1 dia), para com `UploadSourceExpiredError` ("O arquivo original expirou. Envie o vídeo de novo...") e nada muda (RN-UPLOAD-05)
2. Reseta `UploadedFile`:
   - `status = "queued"`
   - `errorMessage = null`
   - Deleta qualquer `Clip` que foi parcialmente gerado (evita duplicatas)
   - Permite opcionalmente atualizar `subtitlePreset`, `clipModel`, `aspectRatio`, etc.
   - O `mode` reenfileirado é derivado de `manualCutsJson != null` (D6), nunca de `clipModel`. Desde 2026-10-11 a importação do YouTube (`ImportYouTubeVideoUseCase`) grava `manualCutsJson`, então o retry mantém o modo manual. Projetos importados antes dessa data, sem `manualCutsJson`, ainda reprocessam em modo automático. Ver `../operacao/checklist-go-live.md`.
3. Envia novo `ProcessVideoEvent` ao Inngest
4. Volta ao Step 1 (reservar créditos, processar, etc.)

## Fluxo: Adicionar Cortes a Projeto Existente (append)

Feature "adicionar mais cortes" a um projeto do YouTube já processado, ou de upload direto enquanto o original existe (RF-PROJ-06). Não reprocessa o vídeo inteiro nem cria projeto novo: cada pedido vira um `ProjectProcessingBatch` próprio (com `s3Key`, custo e status isolados) e baixa só o trecho novo: cortes manuais novos, ou um slice novo escolhido para a IA analisar. O evento `append-clips-events` tem função Inngest dedicada (`appendClipsToProject` em `src/inngest/functions.ts`, `concurrency` de 1 por `uploadedFileId`, `retries: 1`), separada de `processVideoHandler` para não arriscar o fluxo de primeiro processamento.

```mermaid
sequenceDiagram
    autonumber
    actor U as Usuário
    participant UI as Tela Adicionar cortes
    participant UC as AddClipsToProjectUseCase
    participant DB as Postgres
    participant IQ as Inngest append-clips-events
    participant FN as appendClipsToProjectHandler
    participant BE as Backend GPU

    U->>UI: envia cortes manuais ou slice de IA
    UI->>UC: addClipsToProjectAction
    UC->>DB: valida projeto, clipes legados e lote ativo
    UC->>DB: createIfNoActive (trava a linha do UploadedFile)
    UC->>IQ: send com id append-clips-batchId
    IQ->>FN: evento do lote
    FN->>DB: claim-batch (queued para processing)
    FN->>BE: dispatch-youtube-download (job appdl_), só dos cortes ou do slice, em s3Key nova
    BE-->>FN: 202, depois webhook (BackendJob succeeded)
    FN->>DB: validate-and-reserve-credits (lê o download e faz o hold do incremento)
    FN->>DB: mark-batch-processing (s3Key e creditsCost do lote)
    FN->>BE: dispatch-gpu-job (job appproc_) com excluded_ranges ou cortes remapeados
    BE-->>FN: 202, depois webhook com os clipes (tempos do arquivo do lote)
    FN->>DB: createMany de Clip com sourceStartTime e sourceEndTime
    FN->>DB: consome o hold e marca o lote como processed
    Note over FN,DB: Falha após o hold: lote failed, refund só do lote, clipes antigos intactos
```

| Etapa | O que faz | Onde |
|---|---|---|
| Validação | Dono do projeto, `sourceType = YOUTUBE` com `youtubeUrl` (ou `UPLOAD` com o original presente no storage, HEAD via `IStorageGateway`; expirado: `UploadSourceExpiredError`), sem lote ativo, sem clipe legado, corte manual sem sobreposição com clipe existente, slice de IA obrigatório e com fim maior que o início | `AddClipsToProjectUseCase.execute` |
| Criação do lote | Um lote ativo por projeto, criado numa transação que trava a linha do `UploadedFile` | `PrismaProcessingBatchRepository.createIfNoActive` (RNF-IDEM-07) |
| Envio | `inngest.send` com `id: append-clips-${batchId}` (dedupe pelo Inngest) | `InngestQueueGateway.sendAddClipsToProjectEvent` (RNF-IDEM-08) |
| `claim-batch` | UPDATE condicional `queued` para `processing`; evento duplicado sai com `skipped: true`, sem cobrar nem gravar | `appendClipsToProjectHandler` |
| `dispatch-youtube-download` / `wait-youtube-download` / `load-youtube-download-result` | **Ramo UPLOAD (2026-10-20): o step só confere o original (HEAD) e devolve `null`; nenhum download, nada de `wait-youtube-download`. Original ausente: `UploadSourceExpiredError`, lote `failed`, sem hold.** Ramo YouTube: antes de disparar, confere fonte YouTube e cortes/slice. Baixa só os cortes (`manual_cuts`) ou só o slice (`slice`) numa chave nova `youtube/<uuid>/original.mp4`, como job assíncrono `appdl_<batchId>_<runId>` | `buildYouTubeDownloadBody`, `dispatchBackendJob`, `awaitBackendJobResult` |
| `validate-and-reserve-credits` | Usa o resultado do download (no ramo UPLOAD, a duração medida `UploadedFile.durationSeconds`); valida duração e cortes contra o vídeo original; faz o hold do incremento sem alterar `UploadedFile.status` | `parseYouTubeDownloadResult`, `computeEffectiveProcessingDuration`, `HoldCreditsUseCase` (`skipFileStatusUpdate`) |
| `mark-batch-processing` | Grava `s3Key` e `creditsCost` no lote (no upload, o `s3Key` do lote é o do próprio original, que nada apaga) | `ProjectProcessingBatch` |
| `dispatch-gpu-job` / `wait-gpu-job` / `load-gpu-job-result` | Job assíncrono `appproc_<batchId>_<runId>`. Manual: envia os cortes remapeados para o arquivo baixado. Automático: envia os `excluded_ranges` remapeados para a timeline do arquivo do lote. **Ramo UPLOAD:** `s3_key` do original, cortes manuais com os tempos originais; no automático, `excluded_ranges` na timeline original = trechos já usados + fora do slice (`rangesOutsideWindow`), porque o GPU processa o arquivo inteiro | `buildAppendProcessVideoPayload`, `remapOriginalRangeToOutput`, `dispatchBackendJob`, `awaitBackendJobResult` |
| Backend | `/download_youtube` com `slice` baixa um único trecho e devolve `remapped_ranges` com um item. `/process_video` com `excluded_ranges` descarta candidatos da IA que se sobrepõem, antes do `clips_limit` (só modo automático) | `core/youtube_downloader.py::resolve_download_time_ranges`, `core/video_pipeline.py` (`_filter_out_excluded_ranges`) |
| `persist-clips-and-consume` | Insere os clipes com `sourceStartTime`/`sourceEndTime` (tempo no vídeo original, por `remappedRanges` no automático e pelo par `new_start`/`new_end` no manual, tolerância de 0,5 s; no ramo UPLOAD, identidade: igual ao tempo do clipe); consome o hold; lote vira `processed` | `appendClipsToProjectHandler`, `readBackendJobResult`, `resolveClipSourceRange` (mesma função do fluxo normal) |
| `onFailure` | Lote vira `failed` com a mensagem; devolve só o crédito reservado do lote. Nada é apagado e `UploadedFile` não muda | `appendClipsToProject` (`onFailure`) |

**Ciclo de vida do lote:** `queued` para `processing` para `processed`, ou `failed` em qualquer falha após o claim.

**Riscos residuais** (seção "Riscos residuais — feature adicionar cortes" do checklist): a persistência dos clipes e o consumo de crédito não são atômicos (um retry após `createMany` pode duplicar clipes), e um lote fica preso em `queued` se o envio do evento falhar, bloqueando novos cortes naquele projeto.

---

## Sumário: Diferenças Entre Ambientes

| Aspecto | Modal (Produção) | GPU Local (Dev) |
|---------|------------------|-----------------|
| **Deploy wrapper** | `main.py` (decorators Modal) | `local_server.py` (FastAPI) |
| **Secrets** | Modal secrets (`GEMINI_API_KEY`, `ANTHROPIC_API_KEY` se `MOMENTS_PROVIDER=claude`, etc.) | Env vars locais (`.env`) |
| **GPU** | Modal GPU (NVIDIA L40S) | GPU local (ex.: RTX 4090) |
| **Fontes das legendas** | Instaladas no build da imagem (`main.py`, lista de `core/fonts.py`) | `scripts/install-fonts.sh` (manual, uma vez por máquina; sem ele, presets renderizam com fonte substituta sem erro) |
| **Lógica pipeline** | `core/video_pipeline.py` + módulos | Mesmo `core/video_pipeline.py` + módulos |
| **S3 access** | AWS credentials via Modal secrets | AWS credentials via env var `AWS_*` |
| **Download YouTube (`/download_youtube`)** | `main.py::download_youtube` → `core/youtube_downloader.py::download_youtube_to_s3` + `create_object_storage()` | **Mesmo caminho (2026-10-11):** `local_server.py::download_youtube` → `download_youtube_to_s3` + `create_object_storage()` (MinIO em dev). Antes rodava `yt_dlp` via `subprocess` sem validar host e devolvia caminho em `/tmp` |
| **Contrato do download** | `DownloadYouTubeRequest` (`extra="forbid"`, `s3_key` só `youtube/<uuid>/original.mp4`); host fora de YouTube → 400; indisponível → 404; restrição de idade → 403; resto → 500 | Idêntico (mesmo schema e mesmo mapeamento de erros) |
| **Input video** | Chave de storage, baixada pelo `ObjectStorage` | Idêntico: chave de storage (MinIO em dev). Sem atalho de arquivo local nos dois ambientes desde 2026-10-11 (RNF-SEC-19, ver risco 2) |
| **S3 bucket** | Hardcoded: `"ai-podcast-clipper"` | Hardcoded: `"ai-podcast-clipper"` |
| **Jobs assíncronos (RNF-IDEM-09)** | Endpoint web leve faz `.spawn()` (GPU: `AiPodcastClipper.run_process_job`; CPU: `run_download_job` e `run_probe_job` (2026-10-19), `max_containers=2`); idempotência num `modal.Dict` compartilhado entre containers; `/cancel_job` cancela a `FunctionCall` | Duas filas em background no próprio processo: GPU (1 worker) e CPU para download/probe (1 worker, 2026-10-19), **sem limite de tamanho e sem timeout por job** (só dev; ver checklist); idempotência num dicionário em memória (zera ao reiniciar o servidor); `/cancel_job` tira da fila ou impede o callback |
| **Callback para o app** | Precisa de `BACKEND_WEBHOOK_URL` alcançável pela internet: em produção a URL `https://` do app; com o app rodando em `localhost`, só por túnel (cloudflared/ngrok) | Alcança `http://localhost:3000/api/webhooks/backend-jobs` direto, sem túnel |
| **Rate limit por IP (RNF-RL-03)** | `core/rate_limit.py` via `Depends` em cada endpoint; 10/min `/process_video`, 30/min `/download_youtube`, 30/min `/probe_video` (2026-10-19); **por container** (não global) | Mesmo módulo e mesmos defaults, via `dependencies=[Depends(...)]` nas rotas; processo único → limite exato |

**Resultado**: ambos produzem exatamente os mesmos clipes, na mesma ordem, com a mesma qualidade. Não há surpresas ao fazer deploy em produção.

**⚠️ Riscos Conhecidos:**

1. **Chave S3 gerada pelo frontend (inseguro)**: O `s3_key` é gerado no frontend por `CreateProjectClient` (via `utils/generate-upload-path.ts`). O backend não redireciona — apenas processa a chave recebida. Quem tiver o token de autenticação pode processar qualquer `s3_key` no bucket alcançável. Desde 2026-10-11 (RNF-SEC-19) isso fica restrito a chaves `youtube/<uuid>/original.mp4` e `uploads/<userId>/<uuid>/<nome>`; o backend não confere se o `userId` da chave é o dono da requisição (o frontend é a única origem dessas chaves).

2. ~~**Fallback local em produção (leitura de arquivo arbitrário)**~~ — **resolvido (2026-10-11, RNF-SEC-19).** `core/video_pipeline.py::resolve_input_video_path` copiava `s3_key` do disco quando `os.path.exists(s3_key)` era verdadeiro, inclusive no Modal. O ramo foi removido (o vídeo sempre vem do storage) e `ProcessVideoRequest.s3_key` passou a aceitar só os 2 formatos gerados pelo sistema. Testes: `tests/test_process_video_s3_key_hardening.py`, `tests/test_video_pipeline.py::TestResolveInputVideoPath`, `tests/test_local_server.py::TestLocalProcessVideoS3KeyHardening`.

3. ~~**Download YouTube aceita bucket e chave arbitrários**~~ — **resolvido.** O bucket saiu do contrato em 2026-10-10. Em 2026-10-11 entraram `extra="forbid"` e `s3_key` restrito a `youtube/<uuid>/original.mp4` (RNF-SEC-18, `core/schemas.py::DownloadYouTubeRequest`), o que vale para os dois runners. Residual: o chamador com token ainda escolhe qual UUID escrever.

4. ~~**Sem timeout em chamadas ao Modal**~~ — **resolvido (2026-10-17, RNF-IDEM-09).** O frontend não espera mais a resposta do processamento: o POST só recebe o `202` e o `undici.Agent` com `headersTimeout: 0, bodyTimeout: 0` saiu. A espera é um `step.waitForEvent` com teto de 15 min (download) e 20 min (processamento). Se o backend travar ou morrer sem avisar, o step que lê o `BackendJob` falha por tempo limite e os créditos são estornados.

5. ~~**SSRF em local_server.py**~~ — **resolvido (2026-10-11, RNF-SEC-06).** `local_server.py::download_youtube` agora usa `download_youtube_to_s3` (valida o host com `_assert_youtube_host` antes do yt-dlp) com o storage plugável, igual a `main.py`. Host inválido → 400 nos dois runners.

