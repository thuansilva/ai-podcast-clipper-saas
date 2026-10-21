# Levantamento: dados pessoais no Postgres, minimização e criptografia por campo

**Data:** 2026-10-20
**Autor:** security-specialist (levantamento pedido pelo usuário)
**Status:** pesquisa, **não é decisão**. Nada foi implementado no código de produção. As decisões em aberto estão na seção 6.

**Atualização (2026-10-20, depois do commit `fd29e1c`):** parte das recomendações da seção 6 já foi implementada, ainda sem commit. O status de cada uma está na seção 7. As seções 1 a 5 descrevem o código em `fd29e1c` e não foram reescritas; quando divergirem, vale a seção 7.

**Pergunta do usuário:** como proteger os dados do Postgres para que, se o banco vazar, os dados pessoais não vazem junto?

**Método:** cada afirmação sobre código abaixo veio de leitura direta (`Read`/`grep`) no estado do commit `fd29e1c`. Onde algo não pôde ser conferido, está marcado como **não verificado**. Os arquivos `.env`, `.env.example`, `.env.development` e `.env.production` (frontend e backend) **estão bloqueados pelas permissões de acesso** desta sessão. Não foram lidos e nada foi feito para contornar o bloqueio. Por isso o formato real da `DATABASE_URL` de produção (ex.: `sslmode`) não foi conferido.

Caminhos relativos a `ai-podcast-clipper-frontend/`, salvo indicação.

---

## 1. Resumo

- O vazamento mais provável (dump por SQL injection, `DATABASE_URL` vazada, backup exposto) **não é coberto** pela criptografia em repouso do provedor nem por TLS. O banco entrega os dados já descriptografados para quem tem a credencial.
- **Risco de SQL injection hoje é baixo.** Todo acesso é pelo Prisma (queries parametrizadas). O único SQL cru (`$executeRawUnsafe`) está em `src/server/db.ts:54-62`, com nome de savepoint gerado por contador interno e usado só em transação de teste.
- **Email, nome e imagem no banco são redundantes.** O Clerk já é a fonte de verdade e a UI já lê esses dados do Clerk, não do banco. Dá para parar de guardá-los com esforço **M**. Isso vale mais que criptografá-los.
- **`User.password` e `User.emailVerified` são colunas mortas** (legado do Auth.js). Nenhum código de produção escreve ou lê essas colunas. Só o `prisma/seed.ts` grava `password: "password123"` em texto puro, mais 32 fixtures de teste.
- **O dado mais sensível não é o email: é a transcrição.** Ela está em `Clip.transcriptWords` e **também duplicada em `BackendJob.result`**. Essa tabela não tem FK para `User`, então **não é apagada quando o usuário exclui a conta** (achado novo, registrado no checklist). Também existe uma miniatura em data URL de vídeos privados em `UploadedFile.thumbnailUrl`.
- Há dados pessoais e conteúdo do usuário **fora do banco**: logs com email (`sync-user.use-case.ts:55`, `stripe-payment.gateway.ts:77`), o print da resposta do LLM no backend (`core/moments.py:118`), saídas de step memoizadas no Inngest Cloud (transcrição) e a transcrição enviada ao Gemini/Claude.

---

## 2. Inventário de dados pessoais e sensíveis

Classificação: **PII** (dado pessoal direto), **Conteúdo** (conteúdo do usuário, pode conter dado pessoal de terceiros: voz, rosto, fala), **ID externo** (pseudônimo que liga a um provedor que guarda PII), **Operacional**.

### 2.1 `User` (`prisma/schema.prisma:17-40`)

| Campo | Classe | Escrito em | Lido em | Busca/unique/order |
|---|---|---|---|---|
| `id` (= Clerk userId) | ID externo | `PrismaUserRepository.create` (`src/infrastructure/database/repositories/prisma-user.repository.ts:126`), vindo do webhook Clerk (`src/app/api/webhooks/clerk/route.ts:84-89`) | em todo lugar (FK) | PK |
| `email` (`:20`) | **PII** | `SyncUserUseCase` create/update (`src/application/use-cases/users/sync-user.use-case.ts:66,97`); anonimização (`anonymize-user-and-delete-rows.use-case.ts:61`) | `findByEmail` (`prisma-user.repository.ts:49-51`), chamado só em `sync-user.use-case.ts:22`; `select` em `src/app/dashboard/layout.tsx:30`, **que não usa o valor** (o JSX só renderiza `user.credits`, linha 71) | **`@unique`** + busca por igualdade |
| `name` (`:19`) | **PII** | `sync-user.use-case.ts:67,98`; anonimização (`:62`, null) | só no mapeamento repositório → entidade; nenhuma tela lê do banco | não |
| `image` (`:28`) | **PII** (URL do avatar no Clerk) | `sync-user.use-case.ts:68,99`; anonimização (`:63`) | `select` em `dashboard/layout.tsx:30`, sem uso | não |
| `emailVerified` (`:21`) | PII (fraca) | **ninguém** (grep em `src/`, `tests/`, `scripts/`, `prisma/seed.ts`: só aparece no schema e na migration baseline) | ninguém | não |
| `password` (`:22`) | Segredo | **nenhum código de produção**. Só `prisma/seed.ts:13,21,29` (`"password123"` em texto puro) e 32 arquivos de teste de integração (`password: "hashedpassword123"`) | ninguém | não |
| `stripeCustomerId` (`:27`) | ID externo | `sync-user.use-case.ts:71` | checkout/portal (`src/infrastructure/payments/stripe-payment.gateway.ts:26,60`) e webhooks | `@unique`, busca |
| `deletedAt`, créditos, `plan` | Operacional | — | — | — |

O cadastro é 100% no Clerk: `src/components/auth/custom-sign-up-form.tsx:51-53` chama `signUp.create({ emailAddress, password })`, e a senha nunca chega ao nosso servidor. A UI que mostra email e nome lê do Clerk no client: `src/components/dashboard/sidebar/nav-user.tsx:28` e `src/components/user-nav-menu.tsx:49-50` (`user.primaryEmailAddress`, `user.fullName`).

### 2.2 Demais models

| Model.campo | Classe | Escrita / leitura | Busca |
|---|---|---|---|
| `UploadedFile.displayName` (`:86`) | Conteúdo / possível PII | upload: nome do arquivo do usuário (`generate-upload-url.use-case.ts:25`); YouTube: `YouTube Video (<id>)` (`import-youtube-video.use-case.ts:28`); renomear (`rename-project.use-case.ts:26`). Exibido em `src/app/dashboard/projects/[id]/page.tsx:157` | **`contains` + `mode: insensitive`** (ILIKE) em `prisma-uploaded-file.repository.ts:133-137` |
| `UploadedFile.thumbnailUrl` (`:87`) | **Conteúdo sensível**: no upload direto é uma **data URL JPEG/PNG/WebP de um quadro do vídeo privado** (até 200 KB, `src/domain/schemas/generate-upload-url.schema.ts:20-29,46-49`), que pode mostrar o rosto do speaker | `generate-upload-url.use-case.ts:28`, `import-youtube-video.use-case.ts:45` | não |
| `UploadedFile.youtubeUrl` (`:89`) | Conteúdo (revela o que o usuário consome/produz) | `import-youtube-video.use-case.ts:35`; lido em `src/inngest/functions.ts:339,971,981` e `projects/[id]/page.tsx:131` | não |
| `UploadedFile.manualCutsJson`, `errorMessage` | Operacional (títulos de corte digitados pelo usuário) | — | não |
| `Clip.transcriptWords` (`:174`) | **Conteúdo, o mais sensível**: fala transcrita palavra por palavra | `src/inngest/functions.ts:645,1259`; edição em `update-clip.use-case.ts:28-34` / `src/actions/generation.ts:95`; lido em `clip-details-modal.tsx:44`, `clip-editor-modal.tsx:109` | não |
| `Clip.title`, `hook`, `reason` (`:158-161`) | Conteúdo derivado (gerado pelo LLM a partir da transcrição) | `functions.ts:631-635` | **`title`/`hook` com ILIKE** em `projects/[id]/page.tsx:50-51` |
| `BackendJob.result` (`:226`) | **Conteúdo duplicado**: o `result` de `process_video` passa por `.passthrough()` (`src/domain/schemas/backend-job-callback.schema.ts:26-30`) e cada clipe do backend inclui `"words"` (`ai-podcast-clipper-backend/core/clip_pipeline.py:161`). Gravado em `prisma-backend-job.repository.ts:72-80` | não |
| `BackendJob.userId` (`:225`) | ID externo | sem FK, de propósito (comentário no schema). **Não há nenhum caminho de exclusão de `BackendJob`** (o repositório só tem `ensureDispatched`, `hasOtherActiveJobForUser`, `markTimedOut`, `findById` e `complete`) | índice |
| `BackendJob.errorDetail`, `ProjectProcessingBatch.errorMessage` | Operacional (pode trazer detalhe do backend; **não verificado** se inclui URL) | — | não |
| `Subscription.*` | ID externo + operacional | — | `stripeSubscriptionId` `@unique` |
| `CreditTransaction.description` | Operacional (IDs de arquivo, plano, motivo do estorno: `refund-credits.use-case.ts:64`) | — | não |
| `ProcessedWebhookEvent`, `ProcessingOption` | Operacional, sem PII | — | — |

### 2.3 Exclusão de conta hoje

`AnonymizeUserAndDeleteRowsUseCase` (`src/application/use-cases/users/anonymize-user-and-delete-rows.use-case.ts:52-66`) apaga `Clip` e `UploadedFile` e troca email/nome/imagem por `deleted-<id>@anon.local`/null. **Fica para trás:**

- `BackendJob` (com `userId` e, nos jobs `process_video`, a transcrição em `result`). **Lacuna real.**
- `User.stripeCustomerId`, e o customer na Stripe (com email e nome) **não é apagado**: não há `customers.del` em `src/`. Isso pode ser legítimo (retenção fiscal), mas precisa de decisão.
- `CreditTransaction`/`Subscription` ficam por decisão já registrada (auditoria). Sem PII direta.

---

## 3. Viabilidade de minimização

### 3.1 Parar de guardar `email`, `name` e `image`

| Uso atual | Depende do banco? | Alternativa |
|---|---|---|
| Exibir email/nome/avatar na UI | **Não.** Já vem do Clerk (`nav-user.tsx:28`, `user-nav-menu.tsx:49`) | nenhuma mudança |
| `dashboard/layout.tsx:30` faz `select` de email/image | seleciona mas não usa | tirar do `select` (trivial) |
| `SyncUserUseCase` cria o customer Stripe com email/nome | usa o **input do webhook/Clerk**, não o banco | continua igual: o dado transita, não precisa ser persistido |
| `findByEmail` para reaproveitar o `stripeCustomerId` de outra conta com o mesmo email (`sync-user.use-case.ts:22-25`) | sim | **Por leitura, esse caminho já não funciona:** o `create` seguinte viola `@unique` de `email` (e de `stripeCustomerId`), o repositório traduz para `UserAlreadyExistsError` (`prisma-user.repository.ts:150-158`), o `findById` do novo id volta null e o erro é relançado (`sync-user.use-case.ts:83-89`). **Não executado**, deduzido do código. O caso real que isso tentava cobrir (mesma pessoa com novo Clerk id, ex.: migração da instância dev para prod do Clerk) é melhor tratado buscando o customer na Stripe por email (`stripe.customers.search`/`list({ email })`) ou por `metadata.clerkUserId` |
| Webhooks Stripe | usam `stripeCustomerId`/`stripeSubscriptionId`, não email (grep sem uso de email em `src/inngest`, `src/app/api`, `src/actions`) | nenhuma mudança |
| E-mails transacionais enviados pelo app | **não existem** no código (sem SDK de e-mail em `package.json`). Clerk e Stripe mandam os seus | se um dia existir: `clerkClient.users.getUser(id)` no momento do envio |
| Admin/suporte ("achar usuário pelo email") | não há tela de admin no código | Dashboard do Clerk (email → userId) e então o banco pelo `id` |
| Logs/observabilidade | `sync-user.use-case.ts:55` loga email; `stripe-payment.gateway.ts:77` interpola email | trocar por `clerkUserId` |
| Anonimização na exclusão | escreve placeholder | some (nada a anonimizar) |

**Conclusão:** viável. Ficam no banco só `id` (Clerk) e `stripeCustomerId`, ambos pseudônimos. Para reidentificar alguém, o atacante precisa também do Clerk ou da Stripe.

**Custo:** migration de 3 colunas; `UserEntity`/`CreateUserInput`/DTOs/`IUserRepository.findByEmail`; webhook Clerk; seed; **51 arquivos de teste** com `email:` em fixtures (grep em `tests/`). Os fixtures dependem de `db.user.create` com email obrigatório. Dá para fazer em duas fases: deixar a coluna nullable e parar de escrever; depois remover a coluna. Isso evita quebrar tudo de uma vez. **Esforço: M.**

**Risco/perda:** consultas SQL ad hoc ("quem é o usuário X") passam a exigir o Clerk. A dependência do Clerk para identificar um cliente em incidente de billing já existe hoje na prática.

### 3.2 Remover `User.password` e `User.emailVerified`

**Seguro** pelo que foi lido. Nenhuma leitura ou escrita em `src/`. Passos: migration `DROP COLUMN`, remover `password` de `prisma/seed.ts` e dos 32 fixtures de teste. Antes de rodar em produção, conferir no banco real se alguma linha tem valor: `SELECT count(*) FROM "User" WHERE password IS NOT NULL`. Não foi possível conferir porque o banco de produção ainda não está definido. **Esforço: P.** Recomendado antes do go-live: coluna de senha sem uso é um convite para alguém voltar a usá-la errado, e o seed já grava senha em texto puro.

### 3.3 Conteúdo (transcrição, miniatura, URL)

Aqui não dá para minimizar removendo, porque o produto precisa desses dados. Dá para reduzir:

- **`BackendJob.result`**: guardar só o necessário depois de consumido. Opções: (a) limpar `result` (`result = null`) depois que o step `persist-clips-and-consume` grava os clipes; (b) job de retenção que apaga `BackendJob` terminal com mais de N dias; (c) remover `words` do `result` antes de persistir. Somado a isso: apagar `BackendJob` por `userId` em `AnonymizeUserAndDeleteRowsUseCase`. **Esforço: P/M.**
- **Inngest Cloud**: `awaitBackendJobResult` devolve `job.result` de dentro de um `step.run` (`src/inngest/backend-jobs.ts:251-267`). O Inngest **memoiza a saída do step no lado dele**, então a transcrição também fica no Inngest pelo período de retenção do plano (**não verificado** qual é). Mitigação: o step devolver só IDs/chaves e o step seguinte ler os clipes do banco.
- **`thumbnailUrl` em data URL**: alternativa é guardar a miniatura no S3 (prefixo próprio sem expiração, SSE ligado) e manter no banco só a chave. **Esforço: M.**

---

## 4. Criptografia por campo (para o que precisar ficar)

### 4.1 Desenho proposto

```mermaid
flowchart LR
  A[Use case / página] -->|db.user / db.clip| B[Prisma Client Extension<br/>result + query hooks]
  B -->|ciphertext v1:keyId:iv:tag:ct| C[(Postgres)]
  B -->|unwrap DEK na partida / cache| D[AWS KMS<br/>CMK]
  B -->|HMAC-SHA256 normalizado| E[coluna *_bidx<br/>@unique]
```

- **Algoritmo:** AES-256-GCM (`node:crypto`, sem dependência nova), IV aleatório de 96 bits por valor, tag de 128 bits, AAD = `"<model>.<campo>:<id da linha>"`. O AAD impede copiar o ciphertext de uma linha para outra.
- **Formato:** string versionada `v1:<keyId>:<iv>:<tag>:<ct>` (base64url) em coluna `String`. Para `Json`, serializar e guardar como `String` (a coluna troca de tipo).
- **Envelope encryption:** uma DEK (data encryption key) por ambiente, guardada **cifrada pela CMK do AWS KMS** (`@aws-sdk/client-kms`: `GenerateDataKey`/`Decrypt`). A aplicação faz `Decrypt` na partida e guarda a DEK em memória. A credencial IAM com `kms:Decrypt` fica **separada** da `DATABASE_URL`: role da Vercel/OIDC ou secret em outro escopo. Se a DEK ficar no mesmo `.env` da `DATABASE_URL`, quem vaza um vaza o outro e a criptografia não protege nada.
- **Onde plugar:** **Prisma Client Extension** (`$extends` com `query` para cifrar na escrita/filtro e `result` para decifrar na leitura). Middleware (`$use`) está depreciado no Prisma 6 (o projeto usa `^6.5.0`, `package.json:47,102`). Existe a lib `prisma-field-encryption` (47ng), mas ela usa chave em env var, sem KMS, e precisaria de avaliação. Uma extension própria de ~150 linhas com KMS tende a ser mais controlável. **Atenção:** o `db` exportado é um `Proxy` sobre o client (`src/server/db.ts:75`) para transações de teste. A extension precisa ser aplicada no `rawDb` **antes** do Proxy, e é preciso testar que `tx` dentro de `$transaction` também passa pela extension. Há acesso direto a `db.*` fora dos repositórios (`dashboard/layout.tsx`, `projects/[id]/page.tsx`, `functions.ts` etc.), então a criptografia **tem de ficar no client**, não nos repositórios.
- **Blind index para `email`** (só se o email continuar no banco): coluna `emailBidx String @unique` = `HMAC-SHA256(chave_hmac_separada, lower(trim(email)))`. `findByEmail` passa a buscar por `emailBidx`. A chave do HMAC é diferente da DEK. Vaza igualdade (dá para saber se dois usuários têm o mesmo email, ou testar um email conhecido) e não permite busca parcial.

### 4.2 Impacto por campo

| Campo | Consequência de cifrar | Esforço |
|---|---|---|
| `User.email` | precisa de blind index; perde ILIKE/ordenar. **Recomendação: remover em vez de cifrar** (3.1) | M (cifrar) / M (remover) |
| `User.name`, `image` | trivial de cifrar, mas **remover é melhor** | P |
| `Clip.transcriptWords` | Json → String cifrada; ~33% a mais de tamanho (base64) + overhead fixo; leitura decifra cada clipe listado (custo de CPU baixo com AES-GCM nativo, ordem de µs por KB) | M |
| `Clip.title`/`hook` | **quebra a busca** da página do projeto (`projects/[id]/page.tsx:50-51`). Teria de virar busca em memória após decifrar (viável: a página já é paginada por projeto) ou ficar sem cifra | M |
| `UploadedFile.displayName` | **quebra a busca** do dashboard (`prisma-uploaded-file.repository.ts:133-137`), mesmo trade-off | M |
| `UploadedFile.thumbnailUrl` | cifrar 200 KB por linha na listagem pesa; mover para o S3 (3.3) resolve melhor | M |
| `UploadedFile.youtubeUrl` | trivial (sem busca) | P |
| `BackendJob.result` | melhor apagar/limpar (3.3) do que cifrar | P |

### 4.3 Testes

- Unitário: round-trip, IV diferente a cada escrita, tag adulterada → erro, AAD de outra linha → erro, formato versionado, blind index normalizado.
- Integração (Postgres real, padrão `useRollbackTransaction`): gravar pelo `db`, ler a coluna crua com `$queryRaw` e garantir que **não contém o texto puro**; ler pelo `db` e obter o original; `findByEmail` pelo blind index; funcionamento dentro de `$transaction`/`PrismaUnitOfWork`.
- KMS em teste: provider de chave local (DEK fixa de teste) atrás de um port `IKeyProvider`, para não depender da AWS no CI.

### 4.4 Migração de dados existentes

1. Migration aditiva: colunas novas (`*_enc`, `emailBidx`) nullable.
2. Deploy com escrita dupla (texto puro + cifrado) e leitura preferindo o cifrado.
3. Script de backfill em lotes (idempotente, retomável).
4. Deploy lendo só do cifrado. Depois, migration removendo as colunas antigas.
5. Os backups antigos continuam com texto puro até expirarem pela retenção (30 dias sugeridos em `docs/operacao/backup-restore-postgres.md`).

Como o produto **ainda não está em produção** (o provedor do Postgres nem foi definido, segundo `backup-restore-postgres.md:4`), fazer antes do go-live dispensa os passos 2 a 5.

### 4.5 Rotação de chave

- Rotação da **CMK** no KMS (automática anual): transparente, porque só re-embrulha a DEK.
- Rotação da **DEK**: nova DEK com novo `keyId`; escrita nova sempre com a DEK atual; leitura escolhe a DEK pelo `keyId` do prefixo; job de re-cifragem em lotes; depois de 100% migrado, a DEK antiga sai do keyring.
- Rotação da **chave do blind index**: exige recalcular a coluna (precisa do texto puro). Mais um motivo para não guardar email.

### 4.6 Custo de KMS

Com a DEK decifrada uma vez por instância (cold start), o volume de chamadas KMS é baixo. O custo mensal deve ser confirmado pelo `cost-analyst` (CMK + requisições). **Não calculado aqui.**

### 4.7 O que a criptografia por campo NÃO protege

Comprometimento da aplicação em execução (RCE, credencial da Vercel ou do role que decifra): o atacante decifra como a app faz. Ela protege contra **dump/backup/`DATABASE_URL` vazada sozinha**, que é o cenário que o usuário perguntou.

---

## 5. Infraestrutura: o que existe hoje

| Item | Situação verificada | Fonte |
|---|---|---|
| TLS na `DATABASE_URL` | **Não verificável**: `.env*` bloqueados. `src/env.js:9` só valida `z.string().url()`, sem exigir `sslmode`. Nenhuma ocorrência de `sslmode` em `src/`, `prisma/`, `scripts/` e `docs/` | grep |
| Provedor de produção / acesso público | **Não definido** | `docs/operacao/backup-restore-postgres.md:4` |
| Usuário com privilégio mínimo | **Não documentado.** CI usa superusuário `postgres:postgres` (`.github/workflows/ci.yml:68` etc.), normal para CI. Não há separação documentada entre o role de migration (DDL) e o role da app (DML) | grep |
| Postgres local | `docker-compose.yml` publica `5432:5432` (todas as interfaces) com `postgres/postgres`. Só dev, risco baixo; preferir `127.0.0.1:5432:5432` | `docker-compose.yml` |
| Backups | procedimento com `pg_dump` + `gpg --symmetric AES256` documentado, **não automatizado, não executado** | `backup-restore-postgres.md:19,76-86`; `checklist-go-live.md:393` |
| S3 | Block Public Access + SSE-S3 (AES256) documentados, **ainda não aplicados** | `docs/operacao/aws-s3-setup.md:28-32` |
| Logs do frontend | `logger` (`src/lib/observability/logger.ts`) manda para OTLP (Loki) e stdout **sem redação de campos**. Email em `sync-user.use-case.ts:55` e em `stripe-payment.gateway.ts:77` | leitura |
| Traces | `@vercel/otel` (`src/instrumentation.ts:23`) com configuração padrão. Atributos manuais vistos usam `userId`/`uploadedFileId`. **Não verificado** quais atributos a instrumentação automática de `fetch` grava (URL de saída) | leitura |
| Sentry | **não usado** (sem dependência em `package.json`) | grep |
| Prisma query log | `log: ["query"]` só em dev (`src/server/db.ts:10`) | leitura |
| Logs do backend | `print(f"Identified moments response: {response.text}")` (`ai-podcast-clipper-backend/core/moments.py:118`) grava títulos, hooks e trechos derivados do conteúdo nos logs do Modal | leitura |
| Terceiros que recebem conteúdo | Gemini (padrão) ou Claude (`MOMENTS_PROVIDER`, `core/moments_factory.py:31`) recebem a **transcrição completa** (`core/moments.py:30-31`). Inngest guarda saídas de step (3.3). A política de privacidade (`src/app/privacy/page.tsx`) cita genericamente "infraestrutura de processamento de vídeo", sem nomear provedor de IA | leitura |

---

## 6. Recomendação priorizada

### Antes do go-live (baratas e de alto valor)

1. **Remover `User.password` e `User.emailVerified`** e o `password` do seed e dos fixtures. Esforço P.
2. **Apagar/limpar `BackendJob` na exclusão de conta e criar retenção** (limpar `result` depois de consumido, ou apagar jobs terminais com mais de N dias). Fecha a lacuna de LGPD (dado retido depois do pedido de exclusão). Esforço P/M.
3. **Tirar PII de logs**: email em `sync-user.use-case.ts:55` e `stripe-payment.gateway.ts:77`; `print` da resposta do LLM em `core/moments.py:118` (logar só contagem/ids). Esforço P.
4. **Infra do Postgres no provedor escolhido**: TLS obrigatório (`sslmode=verify-full` ou `require`, com guard em `src/env.js` para produção, como foi feito com o Inngest), sem acesso público (IP allowlist/private networking), role da app só com DML e role separado para `migrate deploy`, PITR/backup do provedor ligado. Esforço P (config) + P (guard).
5. **Minimizar `email`/`name`/`image`** (3.1). Fazer antes do go-live evita backfill e migração de dados reais. Esforço M.
6. **Política de privacidade**: citar o provedor de IA que recebe a transcrição, o Inngest (fila) e os prazos de retenção. Ainda há `[A PREENCHER: e-mail de contato]`. Decisão de produto/jurídico.

### Depois do go-live (dependem de decisão e custo)

7. **Criptografia por campo de `Clip.transcriptWords`** (e de `youtubeUrl`) com envelope/KMS (seção 4). Esforço M, mais o custo de KMS a confirmar.
8. **Miniatura fora do banco** (S3 com SSE) ou cifrada. Esforço M.
9. **`title`/`hook`/`displayName` cifrados** só se a busca for redesenhada (busca em memória). Esforço M.
10. **Step do Inngest devolvendo só IDs**, sem a transcrição. Esforço P/M.
11. Redação automática de chaves sensíveis (`email`, `name`, `url`) no `sanitizeFields` do logger, como defesa extra. Esforço P.

### Riscos se nada for feito

- Um dump do banco expõe emails e nomes (reidentificação direta) e **transcrições** de vídeos que podem ser privados, inclusive de usuários que já pediram exclusão (via `BackendJob`).
- A coluna `password` sem uso pode ser reaproveitada por engano. O seed já grava senha em texto puro.

### LGPD em termos práticos

- **Minimização (art. 6º, III):** guardar email/nome que o Clerk já tem e o app não usa é difícil de justificar. Removê-los é a medida mais alinhada.
- **Pseudonimização (art. 13, §4º; art. 12):** com só `clerkId`/`stripeCustomerId` no banco, um dump isolado não identifica a pessoa sem acesso a outro sistema (Clerk/Stripe). Isso reduz o impacto de um incidente e a gravidade de uma eventual comunicação à ANPD/titulares (art. 48), mas **dado pseudonimizado continua sendo dado pessoal**: a obrigação de protegê-lo continua.
- **Eliminação após o pedido do titular (art. 16, art. 18, VI):** precisa cobrir `BackendJob`, logs com PII, saídas do Inngest e a decisão sobre o customer na Stripe (manter só o exigido por obrigação fiscal/legal, art. 16, I).
- **Transparência sobre operadores (art. 9º):** a política deve dizer que a transcrição vai para um provedor de IA. Conferir no contrato/tier do Gemini e da Anthropic se o conteúdo enviado pela API é usado para treino (**não verificado aqui**).

### Decisões que o usuário precisa tomar

1. Remover `email`/`name`/`image` do banco (recomendado) ou manter e cifrar com blind index?
2. Retenção de `BackendJob`: limpar `result` logo depois de consumido, ou apagar a linha depois de N dias (qual N)?
3. Na exclusão de conta, apagar o customer na Stripe ou mantê-lo por obrigação fiscal (e por quanto tempo)?
4. Cifrar a transcrição já no go-live, ou depois? Aceitar a dependência do AWS KMS e o custo (a estimar com o `cost-analyst`)?
5. Aceitar perder a busca no banco por título/hook/nome do projeto se esses campos forem cifrados?
6. Provedor do Postgres de produção (pré-requisito dos itens de TLS, rede e roles).

---

## 7. Status das recomendações (atualizado em 2026-10-20)

Verificado por leitura do código e execução dos testes listados nesta seção. Commit de referência: `fd29e1c`, com as alterações não commitadas de 2026-10-20 por cima.

| # | Recomendação (seção 6) | Status | Detalhe |
|---|---|---|---|
| 1 | Remover `User.password` e `User.emailVerified`, e o `password` do seed e dos fixtures | **Pendente** | Schema sem mudança. Seed (`prisma/seed.ts`) ainda grava `password: "password123"`. Conferência `count(*)` no banco real não feita (sem banco de produção) |
| 2 | Apagar/limpar `BackendJob` na exclusão de conta e criar retenção | **Parcial** | Feito: `deleteByUserId` na anonimização, na mesma `unitOfWork` (`anonymize-user-and-delete-rows.use-case.ts`); callback tardio recebe 404 sem recriar o job (`tests/integration/delete-user-backend-jobs-lgpd.integration.test.ts`). Pendente: retenção por tempo ou após o consumo (decisão do usuário); corrida (`ensureDispatched` usa `upsert`); histórico antigo do Inngest Cloud (retenção não verificada) |
| 3 | Tirar PII dos logs (email em `sync-user` e `stripe-payment`; print do LLM em `core/moments.py`) | **Feito, com resíduo** | Email removido dos dois arquivos; `core/moments.py` loga só contagem e tamanho. Testes: `tests/unit/application/users/sync-user.use-case.test.ts`, `tests/unit/infrastructure/stripe-payment.gateway.test.ts`, `tests/integration/logs-sem-dados-pessoais.integration.test.ts`, backend `tests/test_moments.py::TestIdentifyMomentsDoesNotLogUserContent` e `tests/test_logs_sem_conteudo_do_usuario.py`. Resíduo: URL do YouTube em mensagens de exceção (`core/youtube_downloader.py`, `core/backend_jobs.py`, `core/job_handlers.py`); mensagens de terceiros (Stripe, pydantic); objeto `error` logado em `sync-user.use-case.ts` |
| 4 | Infra do Postgres: TLS, rede privada, roles separados, PITR | **Pendente** | Sem mudança. Provedor ainda não definido; `.env*` continuam bloqueados nesta sessão |
| 5 | Minimizar `email`, `name` e `image` (remover do banco) | **Pendente** | Decisão 1 da seção 6. Sem mudança no código |
| 6 | Política de privacidade (provedor de IA, Inngest, retenção, e-mail de contato) | **Pendente** | Decisão de produto e jurídico. Sem mudança |
| 7 | Criptografia por campo de `Clip.transcriptWords` e `youtubeUrl` (KMS) | **Não iniciado** | Depois do go-live, decisão 4 |
| 8 | Miniatura fora do banco (S3 com SSE) | **Não iniciado** | Depois do go-live |
| 9 | `title`, `hook` e `displayName` cifrados | **Não iniciado** | Só se a busca for redesenhada |
| 10 | Step do Inngest devolvendo só IDs | **Feito (2026-10-20)** | `awaitBackendJobResult` não devolve mais `job.result` (sem `project`, só `{ jobId, status }`); `readBackendJobResult` lê dentro de `persist-clips-and-consume`. Testes: `tests/unit/inngest/backend-jobs-orchestration.test.ts`. Histórico já gravado no Inngest: não verificado |
| 11 | Redação automática de `email`, `name` e `url` no `sanitizeFields` do logger | **Não iniciado** | `sanitizeFields` existe em `src/lib/observability/logger.ts:9` e não redige nada |

### Achados novos desta rodada

- **Corrida de disparo após exclusão:** `ensureDispatched` (`prisma-backend-job.repository.ts`) faz `upsert`, então um disparo depois da exclusão recria o `BackendJob`. Registrado no checklist.
- **Possível bug no `findByEmail` do `SyncUserUseCase`:** por leitura, o ramo tenta criar um usuário com email já existente. O teste unitário mocka o repositório e nenhum teste de integração cobre esse caminho. Não executado; registrado no checklist como "a confirmar".
- **URL do YouTube em erros públicos:** `YouTubeVideoUnavailableError` e `YouTubeAgeRestrictedError` incluem a URL na mensagem, e `map_download_error` a repassa no `detail` do callback. O `detail` é mostrado ao próprio usuário, mas também entra no `errorDetail` do banco.

### Decisões ainda do usuário (seção 6)

Continuam abertas as decisões 1 (remover ou cifrar email/nome/imagem), 2 (retenção do `BackendJob.result`), 3 (customer na Stripe), 4 (cifrar transcrição, KMS), 5 (busca com campos cifrados) e 6 (provedor do Postgres).
