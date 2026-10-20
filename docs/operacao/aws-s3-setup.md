# Configuração do bucket S3 (AWS) para produção

Passo a passo para preparar o bucket real do upload direto de vídeo. O equivalente local é o MinIO
(`./minio-dev-local.md`). Spec de origem: `../historico/superpowers/specs/2026-10-18-upload-direto-de-video-spec.md`
(seção "Fase de produção (S3)"). **Status:** arquivos prontos, ainda não aplicados (sem credenciais AWS).

Arquivos versionados: `./aws/s3-cors.json`, `./aws/iam-policy.json` (frontend), `./aws/iam-policy-backend.json` (backend).
Substitua os placeholders `SEU-BUCKET` e `https://SEU-DOMINIO-DE-PRODUCAO.example` antes de aplicar.

## Fluxo de acesso ao bucket

```mermaid
flowchart LR
  B[Navegador] -- "PUT pré-assinado (CORS)" --> S[(Bucket S3)]
  F[Frontend Vercel<br/>usuário IAM do app] -- "presign PUT/GET, HEAD, Delete" --> S
  F -- "URL pré-assinada GET" --> M[Backend Modal]
  M -- "ffprobe via URL GET; download/upload<br/>usuário IAM do backend" --> S
  B -- "GET pré-assinado (playback do clipe)" --> S
```

## 1. Criar o bucket e endurecê-lo

```bash
export BUCKET=SEU-BUCKET REGION=us-east-1   # use a mesma região de AWS_REGION
aws s3api create-bucket --bucket $BUCKET --region $REGION
# fora de us-east-1 acrescente: --create-bucket-configuration LocationConstraint=$REGION

aws s3api put-public-access-block --bucket $BUCKET --public-access-block-configuration \
  BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true

aws s3api put-bucket-encryption --bucket $BUCKET --server-side-encryption-configuration \
  '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"}}]}'
```

Todo acesso é por URL pré-assinada ou credencial IAM; o bucket nunca é público.

## 2. CORS

```bash
aws s3api put-bucket-cors --bucket $BUCKET --cors-configuration file://docs/operacao/aws/s3-cors.json
```

Escolhas (conferidas no código):

- Métodos `PUT` (upload direto), `GET` e `HEAD` (playback/leitura).
- `AllowedHeaders: ["Content-Type"]`: `put-with-progress.ts` só define `Content-Type` via `XMLHttpRequest`. O
  `Content-Length` é assinado na URL (`createUploadPresignedUrl` passa `ContentLength`), mas é o navegador quem o
  envia sozinho e ele não faz parte do preflight.
- Sem `ExposeHeaders`: o front não lê `ETag` (nem outro header de resposta); o `xhr` só olha `status`.
- Origem: só o domínio de produção. Para testar a partir de `http://localhost:3000` contra o bucket real, adicione
  essa origem temporariamente e remova depois.
- O `Content-Type` enviado precisa ser idêntico ao assinado em `generateUploadUrl`, senão o S3 devolve 403.

## 3. Políticas IAM mínimas

Duas identidades separadas (princípio do menor privilégio), cada uma com uma política:

| Identidade | Arquivo | Operações (origem no código) |
|---|---|---|
| App (Vercel) | `aws/iam-policy.json` | `s3-storage.gateway.ts`: presign `PutObject` (só `uploads/`), presign `GetObject`, `HeadObject` (usa `GetObject`), `DeleteObject` (apagar projeto, clipe, arquivos do usuário), `HeadBucket` do health check (`dependency-health-checks.ts`, usa `s3:ListBucket`) |
| Backend (Modal) | `aws/iam-policy-backend.json` | `S3ObjectStorage`: `download_file` (`GetObject`), `upload_file` (`PutObject`; o boto3 usa multipart em arquivos grandes, daí `AbortMultipartUpload`/`ListMultipartUploadParts`), URL pré-assinada GET para o ffprobe |

Pontos de atenção:

- `s3:ListBucket` é necessário: sem ele o S3 responde 403 (e não 404) a `HeadObject` de chave inexistente, e
  `getObjectMetadata` só trata `NotFound`/404 como "não existe" (qualquer outro erro sobe).
- Prefixos reais: `uploads/{userId}/{uuid}/{arquivo}` (frontend), `youtube/{uuid}/original.mp4` (backend baixa e
  grava) e `clips/...` (backend grava, `compute_clip_output_s3_key`). `uploads/` e `youtube/` expiram em 1 dia
  (`./aws-s3-lifecycle-rules.md`).
- URLs pré-assinadas herdam as permissões de quem as assinou: o backend lê `uploads/` porque a URL é assinada
  pelo app; a política do backend inclui `GetObject` nesses prefixos para o `download_file` do pipeline.

```bash
aws iam create-user --user-name clipper-app
aws iam put-user-policy --user-name clipper-app --policy-name clipper-s3-app \
  --policy-document file://docs/operacao/aws/iam-policy.json
aws iam create-access-key --user-name clipper-app     # guarda no cofre de secrets da Vercel

aws iam create-user --user-name clipper-backend
aws iam put-user-policy --user-name clipper-backend --policy-name clipper-s3-backend \
  --policy-document file://docs/operacao/aws/iam-policy-backend.json
aws iam create-access-key --user-name clipper-backend # guarda no Modal Secret
```

Antes de aplicar, `sed -i 's/SEU-BUCKET/<nome real>/g' docs/operacao/aws/iam-policy*.json` numa cópia (não commite o
nome real se preferir manter genérico). Nunca commite as chaves geradas.

## 4. Ciclo de vida

Aplicar as regras de `./aws-s3-lifecycle-rules.md` (`uploads/` e `youtube/` expiram em 1 dia, `clips/` permanente).

## 5. Variáveis de ambiente do deploy

Frontend (`ai-podcast-clipper-frontend/src/env.js`) e backend (`core/storage/factory.py`):

| Variável | Valor em produção |
|---|---|
| `STORAGE_PROVIDER` | `s3` |
| `S3_ENDPOINT_URL` | **não definir** (com `s3`, definir causa erro nos dois lados) |
| `S3_BUCKET_NAME` | nome do bucket |
| `AWS_REGION` | região do bucket |
| `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` | chave do usuário do app (Vercel) e do backend (Modal Secret `ai-podcast-clipper-secret`, ver `./modal-secret-checklist.md`) |
| `APP_ENV` (backend) | `production` |

Guards de endpoint: `storage-endpoint-guard.ts` (front, `NODE_ENV=production`) e o equivalente no backend
(`APP_ENV=production`) rejeitam `S3_ENDPOINT_URL` com localhost, IP privado/loopback/link-local, nome interno ou sem
`https://`. Com `STORAGE_PROVIDER=s3` e sem endpoint, o guard nem entra em ação; ele protege o caso de um endpoint do
MinIO herdado por engano em um secret de produção.

## 6. Verificação pós-configuração

1. Health check do app: o item `s3` deve ficar saudável (`HeadBucket`).
2. Upload de teste pelo app (arquivo pequeno): sem erro de CORS no console do navegador; o `PUT` retorna 200.
3. HEAD: a confirmação do upload (`confirm-video-upload.use-case.ts`) encontra o objeto; confira também via
   `aws s3api head-object --bucket $BUCKET --key uploads/<userId>/<uuid>/<arquivo>`.
4. Probe: o backend mede a duração via ffprobe na URL pré-assinada de GET (`job_handlers.py`); o projeto deve exibir
   a duração real.
5. Processar um vídeo curto e conferir o clipe em `clips/...` e o playback no navegador.
6. Negativos: `PUT` com `Content-Type` diferente ou corpo de tamanho diferente deve dar 403; `aws s3 ls` com a chave
   do app em prefixo fora de `uploads/youtube/clips` deve ser negado.

## Pendência a validar com credenciais reais

**Checksum na URL pré-assinada (corrigido em 2026-10-19, falta confirmar na AWS):** o SDK v3 embutia
`x-amz-checksum-crc32` e `x-amz-sdk-checksum-algorithm` na URL do `PUT` quando não havia `endpoint`. O checksum era
calculado sobre o corpo vazio na hora de assinar, então o `PUT` do navegador com o arquivo real seria rejeitado.
O teste `tests/unit/infrastructure/storage/s3-storage.gateway.presign.test.ts` reproduziu o problema (RED) e o
`s3-storage.gateway.ts` passou a usar `requestChecksumCalculation: "WHEN_REQUIRED"` também na AWS. A confirmação
final é o passo 2 do roteiro acima com um bucket real.
