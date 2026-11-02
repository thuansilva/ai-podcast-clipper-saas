# Jornada do Usuário

Este documento mapeia a experiência do usuário no AI Podcast Clipper, desde o primeiro contato até o uso recorrente. Reflete as rotas e componentes reais do código (`src/app/**`, `src/components/**`).

## Visão Geral da Jornada

A jornada de um usuário percorre três fases principais: **Descoberta & Onboarding**, **Criação de Conteúdo** e **Gestão & Billing**. Cada fase tem pontos críticos de satisfação, erros esperados e caminhos alternativos.

### Diagrama de Satisfação (User Journey)

```mermaid
journey
    title Jornada do Usuário: AI Podcast Clipper
    section Descoberta & Onboarding
      Landing Page: 4: user
      Página de Preços: 4: user
      Páginas Legais (Termos/Privacidade): 3: user
      Cadastro com Aceite: 3: user
      Primeiro Acesso ao Dashboard: 4: user
    section Criação de Conteúdo
      Criar Novo Projeto (YouTube): 5: user
      Configurar Opções de Vídeo: 4: user
      Enviar para Processamento: 4: user
      Aguardar Processamento: 2: user
      Revisar Clipes Gerados: 5: user
      Baixar / Compartilhar Clipes: 5: user
    section Gestão & Billing
      Gerenciar Projetos Anteriores: 4: user
      Visualizar Saldo de Créditos: 4: user
      Assinar Plano Recorrente: 4: user
      Usar Recorrentemente: 4: user
```

### Significado dos Scores

- **5**: Momento de alegria (clipes prontos, download bem-sucedido)
- **4**: Fluxo intuitivo (cadastro, criação de projeto, billing)
- **3**: Necessário mas com fricção (ler termos legais, esperar confirmação de email)
- **2**: Ponto de dor (esperar processamento, fila/loading state)

---

## Fluxo Detalhado de Navegação

```mermaid
flowchart TD
    Start([Usuário Novo])
    
    Start -->|Visita aioson.com| Landing["/: Landing Page"]
    Landing --> Header["Header: Logo, Links de Navegação"]
    Header -->|Clica Preços| Pricing["/pricing: Página de Preços"]
    Pricing -->|Clica Assinar| CheckAuth{Autenticado?}
    
    CheckAuth -->|Não| SignUp["/signup: Cadastro Clerk"]
    SignUp --> SignUpForm["Custom Sign-Up Form<br/>Email + Senha + Checkbox Termos/Privacidade"]
    SignUpForm -->|Clica Aceitar & Criar Conta| UserCreated["Usuário criado<br/>Clerk webhook sincroniza com DB"]
    
    Landing -->|Clica Footer: Termos| Terms["/terms: Termos de Serviço"]
    Landing -->|Clica Footer: Privacidade| Privacy["/privacy: Política de Privacidade"]
    Landing -->|Clica Footer: Reembolso| Refund["/refund: Política de Reembolso"]
    Landing -->|Clica Footer: Contato| Contact["/contact: Fale Conosco"]
    
    Terms --> CheckLegalContent{"Conteúdo<br/>completo?"}
    Privacy --> CheckLegalContent
    Refund --> CheckLegalContent
    Contact --> CheckLegalContent
    CheckLegalContent -->|Não| LegalTodo["Placeholder: [A PREENCHER]<br/>em alguns conteúdos"]
    LegalTodo --> BackToLanding["Volta ao navegador<br/>ou Footer"]
    
    CheckAuth -->|Sim| Dashboard["/dashboard: Dashboard Principal"]
    UserCreated --> Dashboard
    
    Landing -->|Usuário logado<br/>clica CTA| Dashboard
    
    Dashboard --> DashboardState{Estado do<br/>Dashboard?}
    
    DashboardState -->|Vazio, 1º acesso| FirstAccess["Estado Vazio<br/>Mensagem: Crie seu primeiro projeto"]
    FirstAccess --> CreateProjectBtn["Botão: Criar Novo Projeto"]
    
    DashboardState -->|Com projetos| RecentList["Lista: Vídeos Acessados Recentemente<br/>RecentVideosClient (ou InfiniteProjectsList em /dashboard/projects)"]
    RecentList --> ProjectAction["Clicar em Projeto Existente<br/>ou Criar Novo"]
    
    CreateProjectBtn --> NewProject["/dashboard/new: Criar Projeto"]
    ProjectAction -->|Clica em Projeto| ProjectDetails["/dashboard/projects/[id]:<br/>Detalhes do Projeto"]
    ProjectAction -->|Clica Criar Novo| NewProject
    
    NewProject --> YouTubeSection["Input: Colar URL do YouTube (aba padrão)"]
    NewProject -->|"Aba Enviar arquivo (2026-10-19)"| UploadSection["Input: arquivo de vídeo<br/>(botão, arrastar e soltar, teclado)"]
    UploadSection --> UploadProgress["Envio direto ao storage com progresso<br/>Cancelar envio; aviso ao fechar a aba"]
    UploadProgress -->|"confirmVideoUpload"| Processing
    YouTubeSection --> FetchMeta["API: /api/youtube/info<br/>Busca metadata: título, duração"]
    FetchMeta --> MetadataLoaded["Thumbnail + Duração exibidos"]
    
    MetadataLoaded --> SliceConfig["Slice Configuration:<br/>Slider range (início/fim) em segundos, rótulos mm:ss ou h:mm:ss"]
    SliceConfig --> Options["Opções Dinâmicas:<br/>- GENRE (dropdown, com efeito real desde 2026-10-13)<br/>- AUTO_ZOOM (toggle)"]
    Options --> CreditEstimate["Estimativa de Créditos a Debitar"]
    
    CreditEstimate --> CheckCredits{Créditos<br/>suficientes?}
    
    CheckCredits -->|Não| InsufficientCredit["Toast Error:<br/>Créditos insuficientes"]
    InsufficientCredit --> BillingRedirect["Botão: Ir para Billing"]
    BillingRedirect --> Billing["/dashboard/billing: Planos & Créditos"]
    
    CheckCredits -->|Sim| SubmitBtn["Botão: Começar Processamento"]
    SubmitBtn --> ImportYT["Action: importYouTubeVideo()<br/>Cria UploadedFile<br/>Enfileira job Inngest"]
    ImportYT --> Processing["Status: Processing<br/>Toast: 'Vídeo enfileirado'"]
    
    Processing --> PollStatus["Client: Refetch via router.refresh()<br/>RecentVideosClient (Server Component)"]
    PollStatus --> Loading["Estado: QUEUED → PROCESSING → PROCESSED"]
    Loading --> ProcessingWait["Estado Spinner:<br/>Aguardando backend"]
    
    ProcessingWait --> ClipsReady{Processamento<br/>concluído?}
    
    ClipsReady -->|Erro no Backend| ProcessingError["Status: ERROR<br/>Toast: Exibe erro da API"]
    ProcessingError --> ErrorRecovery["Retry Button<br/>ou Criar novo projeto"]
    
    ClipsReady -->|Sucesso| ProjectDetails
    
    ProjectDetails --> ClipsList["Lista de Clips Gerados:<br/>Thumbnail, Viralidade, Título"]
    ClipsList --> ClipCard["Clip Card:<br/>- Título<br/>- Hook/Descrição<br/>- Virality Score<br/>- Botão Download<br/>- Botão Ver Detalhes"]
    
    ClipCard -->|Clica Download| Download["Download do arquivo MP4<br/>Sem marca d'água"]
    ClipCard -->|Clica Ver Detalhes| ClipModal["Clip Details Modal:<br/>- Metadata completa<br/>- Transcript<br/>- Botão Editar Legenda"]
    ClipCard -->|Clica Editar Legenda| EditModal["Clip Editor Modal:<br/>- Selector de preset<br/>- Salva alterações via updateClip"]
    ClipCard -->|Clica Agendar Publicação| ScheduleBtn["Botão: Agendar Publicação<br/>[Não funcional/Placeholder visual]"]
    ClipCard -->|Clica Excluir| DeleteModal["Confirmação:<br/>Excluir clipe permanentemente"]
    
    ProjectDetails -->|Voltar Dashboard| Dashboard
    ProjectDetails -->|Editar Projeto| EditProject["/dashboard/projects/[id]/edit:<br/>Ajustar configurações"]
    EditProject --> UpdateProject["Re-processar com<br/>novas opções"]
    UpdateProject --> Processing
    
    Dashboard -->|Clica Billing| Billing
    
    Billing --> ActiveSubCheck{Tem<br/>assinatura<br/>ativa?}
    
    ActiveSubCheck -->|Sim| ActiveCard["Active Subscription Card:<br/>- Plano (Starter/Pro)<br/>- Data de renovação<br/>- Créditos restantes"]
    ActiveCard --> ManageAction["Botão: Gerenciar Assinatura<br/>→ Portal Stripe"]
    
    ActiveSubCheck -->|Não| CreditStatus["Status de Créditos:<br/>- Total disponível<br/>- Créditos de assinatura<br/>(subscriptionCredits)"]
    CreditStatus --> PlansDisplay["Mostrar Planos:<br/>- Monthly vs Annual toggle<br/>- Starter: $15 ou $9.50/mês<br/>- Pro: $29 ou $19/mês"]
    
    PlansDisplay --> SelectPlan["Clicar em Plano"]
    SelectPlan --> Checkout["Action: createCheckoutSession(priceId)<br/>→ Stripe Checkout"]
    Checkout --> StripePayment["Usuário completa<br/>pagamento no Stripe"]
    StripePayment --> WebhookStripe["Webhook Stripe<br/>→ /api/webhooks/stripe"]
    WebhookStripe --> UpdateSub["Cria/Atualiza Subscription<br/>Adiciona subscriptionCredits"]
    UpdateSub --> ActivateSub["Status: active<br/>Créditos renovados"]
    ActivateSub --> BackToDash["Volta ao Dashboard"]
    
    ManageAction --> StripePortal["Portal Stripe:<br/>Atualizar cartão<br/>Cancelar assinatura<br/>Ver faturas"]
    StripePortal --> BackToDash
    
    BackToDash --> Recurrence["Usuário cria mais projetos<br/>com créditos renovados<br/>mensalmente/anualmente"]
    
    Recurrence --> BillingFailure{Pagamento<br/>falha?}
    
    BillingFailure -->|Sim| PaymentFailed["Subscription Status: past_due<br/>(Ver: visao-fluxo-pagamento.md)"]
    PaymentFailed --> Grace["Carência: 3 dias<br/>Créditos bloqueados"]
    Grace --> UserNotified["Email: Pagamento falhou<br/>Ação: Atualizar cartão no Portal"]
    
    BillingFailure -->|Não, renovado| Recurrence
```

---

## Fases Detalhadas

### 1. Descoberta & Onboarding

**Estrutura da home `/` (atualizada em 2026-10-21, RF-UI-10)**: Hero → Como funciona → Funcionalidades → Demonstração → Planos e preços → Edição manual vs. Podcast Clipper → Perguntas frequentes → CTA final → Footer. O header ancora as seções (`/#como-funciona`, `/#funcionalidades`, `/#precos`, `/#faq`). Todo texto é em português do Brasil e só anuncia o que está implementado; foram removidos da landing os selos sem lastro (4K, 60 FPS, "créditos nunca expiram", plano Enterprise/API/white-label, "Viral Score 94/100", "10 clipes em 3 minutos", custo por clipe) e o carrossel com imagens de banco de imagens.

**Rotas**: `/` → `/pricing` → `/terms`, `/privacy`, `/refund`, `/contact` → `/signup`

| Componente | Responsabilidade | Rota |
|---|---|---|
| `Header` | Nav principal, logo, links de autenticação | `/` |
| `HeroSection` | Proposta de valor (h1) e CTA: visitante → `/signup`, logado → `/dashboard` | `/` |
| `HowItWorksSection` | "Como funciona": 3 passos numerados (`<ol>`, "01/02/03" em ouro, título + uma frase curta, sem cards), âncora `#como-funciona` | `/` |
| `FeaturesSection` | "Funcionalidades" em dois níveis: 3 destaques (`HIGHLIGHTS`: Cortes com IA, Enquadramento em quem fala, Legendas com 10 estilos) e lista compacta "Também incluso" (`ALSO_INCLUDED`, 8 itens, ícone de linha + título + meia linha), sem cards; detalhes de créditos, privacidade, idioma e prazo de 1 dia do upload ficam no FAQ; âncora `#funcionalidades` | `/` |
| `SectionHeading` | Cabeçalho único das seções da home: h2 à esquerda + no máximo uma frase de apoio (sem eyebrow) | `/` |
| `ProductPreview` | Demonstração visual (vídeos de exemplo 16:9 → 9:16, prévia aproximada de 3 estilos de legenda), âncora `#demo`; só inicia sozinha se não houver `prefers-reduced-motion` | `/` |
| `PricingSection` | "Planos e preços" Starter/Pro, mensal/anual; valores de `src/config/plans.ts` (mesma fonte da tela de billing); CTA visitante → `/signup`, logado → `/dashboard/billing`; âncora `#precos` | `/` e `/pricing` |
| `ComparisonSection` | "Edição manual vs. Podcast Clipper" (comparação qualitativa, sem números de tempo/custo de edição), âncora `#por-que-nos` | `/` |
| `FAQSection` | 11 perguntas de `src/config/faq.ts` (créditos, falha, idiomas, upload, YouTube bloqueado, enquadramento, exclusão de dados), âncora `#faq` | `/` e `/pricing` |
| `FinalCtaSection` | CTA final (mesma regra de login do hero), âncora `#comecar` | `/` |
| `PricingComparisonTable` | Tabela de planos só com diferenças reais (créditos, duração máxima do vídeo, 2 GB) | `/pricing` |
| `Footer` | Links legais, redes sociais | todos |
| `PricingToggleTabs` | Monthly / Annual toggle | `/pricing` |
| `Custom Sign-Up Form` | Email, senha, checkbox Termos/Privacidade obrigatório | `/signup` |

**Fluxo de Erro**: 
- Se checkbox não marcado → aviso de validação
- Se email já existe → erro do Clerk
- Webhook Clerk sincroniza novo usuário com `db.user`

---

### 2. Criação de Conteúdo

**Rotas**: `/dashboard` → `/dashboard/new` → `/dashboard/projects/[id]` → `/dashboard/projects` (lista)

**Fluxo adicional de login social:**
- `/sso-callback`: Rota do Clerk (`AuthenticateWithRedirectCallback`) para completar login com Google/social

#### 2.1 Primeiro Acesso (Empty State)
- **Componente**: `RecentVideosClient` mostrando estado vazio
- **Estado**: Nenhum projeto anterior
- **Mensagem**: "Nenhum projeto recente."
- **CTA**: Botão "Criar Novo Projeto" disponível no layout

#### 2.2 Criar Novo Projeto

**Rota**: `/dashboard/new`
**Componentes**:
- `CreateProjectClient` (modo config, `isConfigRoute=true`)
- Input URL YouTube com debounce
- API: `/api/youtube/info` → fetch de metadata (título, duração, thumbnail).
  Exige sessão autenticada (`401 Unauthorized` sem Clerk session) e aplica
  rate limit de 20 req/min por usuário (`429 Too many requests`) — ver
  RF-SEC-02. Nos dois casos, `CreateProjectClient.handleFetchMeta` exibe um
  toast com a mensagem de erro retornada pela API.

**Opções Dinâmicas** (as únicas escolhíveis pelo usuário nesta tela):
```
GENRE
  └─ humor, perguntas, jogos, outros (default) — ver prisma/seed.ts
AUTO_ZOOM
  └─ toggle (default: true)
```

(Busca de opções: `getProcessingOptions()` → `ProcessingOption` tabela)

**Atualização (2026-10-13 — decisão de produto, não bug):** `CLIP_MODEL`
("Modelo do Clipe (Modo de IA)") e `ASPECT_RATIO` ("Proporção") deixaram de
ser seletores nesta tela. Eles nunca tiveram efeito real no pipeline —
`clipModel` nunca é lido por `process-video-payload.service.ts`, e
`aspect_ratio` é aceito pelo schema do backend
(`core/schemas.py::ProcessVideoRequest`) mas "NOT YET implemented" — e expor
uma escolha sem efeito confundia o usuário. Os dois campos continuam
existindo em `UploadedFile.clipModel`/`UploadedFile.aspectRatio` e são
persistidos a cada criação/retry com um valor fixo (mesmo default de antes:
`getDefaultOptionValue(options.CLIP_MODEL)`/`getDefaultOptionValue(options.ASPECT_RATIO)`),
só não são mais editáveis pelo usuário. `GENRE`, por outro lado, passou a ter
efeito real: condiciona o prompt de detecção de momentos virais no backend
(trabalho em paralelo, mesma rodada).

**Atualização (2026-10-13):** o seletor `GENRE` fica escondido quando o modo
de corte é "Manual" (`isManual === true`, ver seção 2.2.1 abaixo) — o corte
manual nunca passa pela IA de identificação de momentos (RN-PIPE-MANUAL-08),
então o gênero não tem efeito nenhum nesse caso; mostrá-lo sugeriria ao
usuário um controle que não faz nada, mesmo raciocínio que já tinha sido
aplicado a `CLIP_MODEL`/`ASPECT_RATIO`. Nenhuma mudança no valor persistido
(continua sendo enviado com o último valor escolhido/default; o backend só o
ignora em modo manual).

#### 2.2.1 Modo dos cortes: Automático ou Manual (RF-PIPE-08)
No topo do card "Configurações do Corte" (`CreateProjectClient`) há um radio group
"Como os cortes serão definidos":
- **Automático (padrão)**: "a IA escolhe os melhores momentos". Mostra o
  Fatiador Inteligente (seção 2.3) e envia `mode: "auto"` com
  `sliceStartTime`/`sliceEndTime`. Comportamento inalterado.
- **Manual**: "eu defino os cortes". O Fatiador é **escondido** (ele serve para a
  IA escolher dentro de um trecho; no manual o usuário já escolheu os cortes) e
  aparece o editor de cortes:
  - Uma linha vazia ao entrar; cada linha tem um **slider de dois pontos** (início e
    fim, de 0 até a duração real, passo de 1s; setas movem 1s) **sincronizado** com os
    campos de texto: mover o slider preenche os dois campos; digitar um par válido
    move o slider; texto inválido/incompleto não move o slider e mostra o erro como
    antes. O limite de 60s vale ao arrastar: o ponto que não foi movido acompanha
    (janela arrastável). O slider de uma linha nova sugere 0:00-0:30 (ou 30s logo
    depois do fim do último corte válido, sem passar do fim do vídeo), mas os campos
    ficam vazios até o usuário interagir. Pontos nomeados "Início do corte N
    (deslizante)"/"Fim do corte N (deslizante)" com `aria-valuetext` em tempo. Cada
    linha tem ainda Início, Fim (`mm:ss` ou `h:mm:ss`,
    convertidos por `src/lib/time-format.ts`) e Título opcional (até 200 caracteres),
    mais botão "Remover corte N" (na última linha restante ele só limpa os campos).
  - Validação por linha (`src/lib/manual-cut-rows.ts`, reaproveitando
    `MAX_MANUAL_CUTS` = 50 e `MAX_MANUAL_CUT_DURATION_SECONDS` = 60 de
    `manual-cut.schema.ts`): formato inválido, fim <= início, corte > 60s, início
    ou fim além da duração do vídeo (`metadata.durationSeconds`; o backend só
    rejeitaria isso com 422 depois do download). Mensagens com `role="alert"`
    ligadas ao campo por `aria-invalid` + `aria-describedby`. Campo vazio não
    mostra erro, mas bloqueia o envio.
  - Sobreposição entre cortes vira **aviso não bloqueante** (`role="status"`).
  - "Adicionar corte" desabilita em 50 cortes, com texto explicando o limite.
  - Custo mostrado com `calculateManualCutsCredits` sobre os cortes válidos (mesmo
    cálculo que o Inngest usa na reserva); `cost > userCredits` usa o custo do modo
    ativo. O botão "Confirmar e Processar" fica desabilitado sem cortes, com corte
    inválido/incompleto ou sem créditos.
  - Envio: `importYouTubeVideo({ mode: "manual", manualCuts })` com tempos absolutos
    em segundos e **sem** `sliceStartTime`/`sliceEndTime`.
- **Limitações conhecidas**: (1) o seletor **não aparece em modo edição/retry**
  (`editMode`, `retryProjectAction`); o fluxo de retry segue como antes. (2) O vídeo
  inteiro ainda é baixado do YouTube e guardado no storage, mesmo que só alguns
  segundos sejam cortados; baixar só os trechos é uma etapa futura. Desde
  2026-10-11 (RN-PIPE-MANUAL-16/17, `src/domain/services/processing-duration.service.ts`),
  o limite do plano no modo manual é aplicado à **soma dos cortes**, não ao vídeo
  inteiro, e um corte além do fim do vídeo falha antes da reserva de créditos.

#### 2.2.2 Enviar Arquivo (upload direto, 2026-10-19)

**Como chegar**: a home `/dashboard` (o componente fica embutido nela; a configuração do upload abre na própria home) ou `/dashboard/new`, alternância de origem "Link do YouTube" | "Enviar arquivo". A aba padrão continua sendo o YouTube.

- **Escolher o arquivo**: campo de arquivo com rótulo visível (aceita tipos de vídeo e até 2 GB), arrastar e soltar, tudo operável por teclado. A validação no navegador é só feedback; o servidor valida de novo. Erros aparecem abaixo do campo com `role="alert"`.
- **Configuração**: mostra a miniatura do vídeo (banner), sem player; o usuário digita os tempos nos campos e sliders, como no YouTube. A miniatura vem de um quadro não escuro (ver "Miniatura" abaixo).
- **Botão de envio**: no upload o botão chama-se **"Enviar e processar"** (YouTube e edição continuam "Confirmar e Processar") e um texto ao lado diz que o envio do arquivo só começa quando o usuário clica nele. Escolher o arquivo, editar campos, mexer nos campos ou apertar Enter nos campos não envia nada.
- **Estimativa**: a duração lida do próprio arquivo, no navegador, serve para estimar créditos e os cortes manuais. A tela avisa que a duração e o custo finais são confirmados depois da análise do arquivo. A cobrança usa a duração medida no servidor (Step 0b do pipeline).
- **Envio**: barra de progresso e texto em `role="status"` ("Enviando arquivo… N%"). O botão **Cancelar envio** fica ativo só durante o envio. Enquanto envia, a página avisa para não fechar a aba e o navegador pede confirmação ao tentar fechá-la. Depois do envio aparece "Criando o projeto…".
- **Depois do envio**: `confirmVideoUpload()` confere o arquivo no storage e enfileira o processamento. Depois, o componente volta ao estado inicial da home (sem tela de configuração, arquivo e progresso limpos, aviso de fechar a aba desarmado) e chama `router.push("/dashboard")` + `router.refresh()`, para "Acessados Recentemente" mostrar o novo projeto. O reset local é necessário porque, já estando em `/dashboard`, o componente não remonta (bug corrigido em 2026-10-20: a tela ficava presa em "processando"). No YouTube a configuração fica em `/dashboard/new`, então a navegação já descarta o estado.
- **Mensagens de erro**: conexão caiu durante o envio; link de envio expirado ou armazenamento recusou o arquivo; "Envio cancelado."; falha de confirmação. Um arquivo que não é vídeo só é recusado depois da análise: o projeto vira `failed` com o motivo do backend.
- **Miniatura**: gerada no navegador (até 480 px, JPEG) e guardada no banco, porque o arquivo em `uploads/` expira em 1 dia. Para não sair preta (podcasts abrem com fade), tenta 10% da duração (máx. 30s), depois 25%, 50% e 75%, e fica com o primeiro quadro de brilho médio acima do limiar; se todos forem escuros, usa o último.
- **Limitação conhecida**: envio cancelado ou abandonado deixa um projeto em "queued" na lista, sem limpeza. Ver `../operacao/checklist-go-live.md`.

#### 2.3 Configuração do Slice (modo Automático)
- **Slider Range**: min = 0, max = duração real do vídeo, **em segundos** (passo de
  1s; antes era em minutos inteiros e os últimos segundos de um vídeo como 10:50 eram
  inalcançáveis). Rótulos de início/fim e "Duração total" em `mm:ss`/`h:mm:ss`.
- **Trecho mínimo**: 1s. `sliceStartTime`/`sliceEndTime` são enviados em segundos
  exatos (também no retry em modo edição, que lê o trecho salvo já em segundos).
- **Custo**: `calculateVideoCredits(fim - início)` (1 crédito por minuto ou fração,
  mínimo 1), igual à reserva do Inngest.
- **Padrão**: primeiros 5 minutos ou duração do vídeo, se menor

#### 2.4 Estimativa de Créditos
- Calculado no frontend (`calculateVideoCredits`/`calculateManualCutsCredits`,
  baseado na duração do slice ou soma dos cortes manuais — não no `clipModel`,
  que não influencia custo) e re-validado pelo Inngest na reserva.
- **Se insuficientes**:
  - Toast: "Créditos insuficientes"
  - Botão: "Ir para Billing" → `/dashboard/billing`

#### 2.5 Submissão
- **Action**: `importYouTubeVideo()` (YouTube) ou `confirmVideoUpload()` (arquivo enviado, depois do PUT no storage)
- **Cria**: `UploadedFile` com `status = 'queued'` (no upload, o registro nasce antes do envio, em `generateUploadUrl`)
- **Enfileira**: Job Inngest
- **Toast**: "Vídeo enfileirado"
- **Redirecionamento**: usuário vê lista de projetos/estado vazio com polling

#### 2.6 Aguardando Processamento
- **Componente**: `RecentVideosClient`
- **Polling**: `setInterval` chama `router.refresh()` (refetch do Server Component, `recent-videos-client.tsx:64-75`) — não é uma rota de API dedicada
- **Estados**:
  - `QUEUED`: em fila do Inngest. No upload direto, inclui a análise do arquivo (probe, Step 0b), que leva o tempo de um job do backend
  - `PROCESSING`: GPU/backend processando
  - `PROCESSED`: clips prontos
  - `ERROR`: falha no pipeline (ver detalhes em `./visao-fluxo-processamento-video.md`)

#### 2.7 Revisar Clipes Gerados

**Rota**: `/dashboard/projects/[id]`
**Componentes**:
- `RecentVideosClient` (em modo detalhes)
- `ClipCard` (cada clipe gerado)
  - Thumbnail (frame do clipe)
  - Título (gerado automaticamente ou editável)
  - Hook (trecho inicial, para social)
  - Virality Score (0.0–1.0, calculado pelo Gemini)
  - **Clipe de corte manual (RF-PIPE-08)**: no lugar da porcentagem de viralização
    (que vem do Gemini, que não roda no modo manual) o card mostra o texto
    **"Corte Manual"** (ícone decorativo `aria-hidden`; o rótulo é texto real, lido
    por leitor de tela). `ClipDetailsModal` mostra o mesmo rótulo e omite a seção
    "Por que é viral?". Regra em `src/domain/services/clip-origin.service.ts`
    (`isManualCut`): manual se `UploadedFile.manualCutsJson != null`, com fallback
    legado para clipe sem nota, gancho e motivo (projetos YouTube manuais criados
    antes de `manualCutsJson` ser persistido na importação). A página
    `/dashboard/projects/[id]` calcula e passa `isManual` ao `ClipCard`. Clipe
    automático sem nota (ex.: falha do Gemini, mas com gancho) continua mostrando `--`.
  - Botão: Download (MP4, sem marca d'água → S3)
  - Botão: "Ver Detalhes"

- `ClipDetailsModal` (ao clicar "Ver Detalhes")
  - Metadata completa (timestamps, duração, aspectRatio, subtitle preset)
  - Transcript (palavras com timestamps)
  - Botão: "Editar" (abre `ClipEditorModal` — placeholder para edição de legenda/crop)

#### 2.8 Gerenciar Projetos

**Rota**: `/dashboard/projects` (lista) ou `/dashboard/projects/[id]/edit`

| Ação | Descrição | Componente |
|---|---|---|
| Renomear | Editar `displayName` do `UploadedFile` | Dialog/AlertDialog inline em `RecentVideosClient` |
| Reprocessar | Mudar opções (GENRE, etc.) e re-enfileirar | `CreateProjectClient` em modo edit |
| Deletar | Hard-delete do `UploadedFile` e clipes relacionados (+ arquivos S3) | AlertDialog inline em `RecentVideosClient` |
| Adicionar cortes | Abre a tela de um novo lote (cortes manuais ou IA em um slice novo) sem apagar os clipes existentes | Botão no cabeçalho, `/dashboard/projects/[id]/add-clips` (seção 2.10) |

---

#### 2.9 Cabeçalho da Tela de Projeto, Toolbar, Vídeo Original e Busca (2026-10-13; redesenhado em 2026-10-14)

**Rota**: `/dashboard/projects/[id]`

- O cabeçalho mostra o título do projeto e, abaixo, uma linha de **3 chips** (`project-stats`), nesta ordem: o chip clicável **"Vídeo original"** (ícone e rótulo em `--ouro`, sem a duração; ela aparece dentro do popover); a **soma da duração dos cortes gerados** do projeto inteiro, no formato "X min de cortes gerados" (RF-PROJ-07, RN-PROJ-DUR-01), em `--chart-3` (verde-menta); e a quantidade de cortes ("1 corte gerado" / "N cortes gerados"), em `--chart-4` (azul-acinzentado). Os dois chips de métrica têm texto e ícone na cor, fundo tingido a 10% e borda a 30%. As duas métricas valem para TODOS os cortes, não dependem da página nem da busca.
- Acima do grid, na linha do título "Cortes Gerados", há uma **toolbar alinhada à direita** (empilha no mobile), nesta ordem: **campo de busca** e botão **Adicionar cortes** (leva à seção 2.10).
- O **vídeo original** não é mais um banner: fica escondido atrás do chip do cabeçalho (`original-video-trigger`; o nome acessível é o próprio texto visível, sem `aria-label`). Até 2026-10-14 era um botão de ícone na toolbar. Ao clicar abre um popover com thumbnail, nome, "X min de duração" e o link de texto **"Assistir no YouTube"** (a URL crua não é exibida), que abre em nova aba com aviso para leitor de tela (RF-UI-06). O link é remontado a partir da URL canônica, nunca do valor bruto salvo, e só aparece se a URL for válida. O botão some se o projeto não tiver thumbnail nem URL.
- A **busca de cortes** (RF-UI-08) é um formulário GET com `?q=`: filtra no servidor por título ou gancho, sem diferenciar maiúsculas. A paginação passa a usar a contagem filtrada e preserva `q`. Sem resultado, aparece "Nenhum corte encontrado para '...'" com link para limpar a busca.

- **Feedback de cortes em geração** (RF-UI-09, 2026-10-14): enquanto houver `ProjectProcessingBatch` em `queued`/`processing`, o topo da seção "Cortes Gerados" mostra um banner discreto ("Gerando N cortes… Isso pode levar alguns minutos. A página atualiza sozinha.") e, na 1ª página sem busca, cards placeholder no grid, antes dos cortes existentes, no mesmo formato vertical do card de corte (shimmer e spinner só animam sem `prefers-reduced-motion`). Lote manual: 1 card por corte pedido, com título (se houver) e "mm:ss – mm:ss" do vídeo original; lote de IA: 1 card "IA analisando mm:ss – mm:ss". Cada card mostra "Na fila" ou "Gerando…". A página faz `router.refresh()` a cada 5 s enquanto houver lote ativo; quando termina, os placeholders somem, os cortes novos aparecem e um toast "Novos cortes prontos!" é exibido. O botão **Adicionar cortes** fica desabilitado (`aria-disabled`, "Aguarde os cortes em geração terminarem") durante a geração. Se o lote **mais recente** falhou, um alerta mostra o motivo e que os créditos reservados do lote foram devolvidos (ou que nada foi cobrado); ele some ao criar um novo lote (sem notificação persistente). Seletores: `clips-generating-banner`, `clip-generating-placeholder`, `clips-batch-failed-alert`.

---

#### 2.10 Adicionar Cortes a um Projeto Existente (2026-10-13)

**Rota**: `/dashboard/projects/[id]/add-clips` (projetos do YouTube e de upload direto, este enquanto o arquivo original existir)

O usuário adiciona cortes a um projeto já processado sem apagar os clipes existentes, pagando só pelo incremento (RF-PROJ-06, RF-UI-07, RF-BILL-13).

```mermaid
flowchart TD
    A["Detalhes do projeto<br/>botão Adicionar cortes"] --> B["Tela Adicionar cortes"]
    B --> C{"Projeto bloqueado?"}
    C -->|"Upload com original expirado, tem clipe legado ou lote em andamento"| D["Aviso de bloqueio, sem formulário"]
    C -->|"Não"| E["Trilha dos trechos já usados"]
    E --> F{"Modo"}
    F -->|"Manual: eu defino os cortes novos"| G["Corte que se sobrepõe a clipe existente é bloqueado"]
    F -->|"IA gera mais"| H["Slice novo escolhido pelo usuário"]
    G --> I["Custo do incremento"]
    H --> I
    I -->|"Enviar"| J["Lote criado (queued), processado em segundo plano"]
    J --> K["Clipes antigos continuam; os novos aparecem quando o lote termina"]
```

- Corte manual que se sobrepõe a um clipe existente é bloqueado, no servidor e no cliente (RN-PROJ-APPEND-03). Trechos apenas encostados são permitidos.
- "IA gera mais" sempre exige um slice novo. A IA nunca reanalisa o vídeo inteiro, e os trechos já usados dentro do slice são excluídos (RN-PROJ-APPEND-04).
- Projeto com clipe manual do YouTube criado antes desta feature (sem tempo de origem) não aceita cortes novos (RN-PROJ-APPEND-02).
- Projeto de upload direto (2026-10-20): liberado enquanto o original existe em `uploads/` (expira em 1 dia). Se expirou, a tela mostra o bloqueio "O arquivo original expirou. Envie o vídeo de novo para fazer novos cortes." (RN-PROJ-APPEND-06). No cabeçalho não há link "Assistir no YouTube"; ficam miniatura, nome e duração.
- Só um lote pode estar ativo por projeto. Enquanto houver um em `queued` ou `processing`, a tela mostra o aviso de bloqueio (RNF-IDEM-07).
- Fluxo de processamento: ver `visao-fluxo-processamento-video.md`, seção "Adicionar Cortes a Projeto Existente".
- Cabeçalho (2026-10-14): card com a thumbnail do vídeo original (placeholder com ícone quando não há), o rótulo "Adicionar cortes", o nome do projeto, a duração em minutos e o link em texto **"Assistir no YouTube"** (href canônico via `YouTubeUrl`, nova aba; a URL crua não é exibida e URLs inválidas não viram link). Abaixo, uma linha informativa: "Você só paga pelos cortes novos. Os cortes já gerados continuam intactos." Seletores: `append-video-thumbnail`, `append-video-thumbnail-placeholder`, `append-video-meta`, `append-youtube-url`.

---


### 3. Gestão & Billing

**Rota**: `/dashboard/billing`

#### 3.1 Status de Créditos
- **Card 1**: "Saldo Total Disponível" = `user.credits` (soma de todos os tipos)
- **Card 2**: "Cota de Assinatura" = `user.subscriptionCredits` (renovado mensalmente/anualmente)

#### 3.2 Assinatura Ativa
Se `subscription.status = 'active'` ou `'past_due'`:
- **Component**: `ActiveSubscriptionCard`
- **Info**:
  - Plano (Starter / Pro)
  - Data de renovação (`currentPeriodEnd`)
  - Créditos restantes antes da renovação
  - Botão: "Gerenciar Assinatura" → Portal Stripe

#### 3.3 Selecionar Plano
- **Toggle**: Monthly / Annual
- **Planos Disponíveis**:
  - **Starter Monthly**: $15/mês, 150 créditos/mês
  - **Starter Annual**: $114/ano ($9.50/mês), 1.800 créditos/ano
  - **Pro Monthly**: $29/mês, 300 créditos/mês
  - **Pro Annual**: $228/ano ($19/mês), 3.600 créditos/ano

#### 3.4 Checkout
- **Action**: `createCheckoutSession(priceId)`
- **Integração**: Stripe Checkout
- **Webhook**: `/api/webhooks/stripe` (webhook do Stripe)
  - Cria/atualiza `Subscription`
  - Adiciona `subscriptionCredits` ao usuário
  - Status: `active` ou `past_due`

#### 3.5 Falha de Pagamento
- **Trigger**: Webhook Stripe `invoice.payment_failed`
- **Estado**: `subscription.status = 'past_due'`
- **Ação Automática**: Carência de 3 dias (ver **`./visao-fluxo-pagamento.md`** para detalhe)
- **User Action**: Email notificando falha → Atualizar cartão no Portal Stripe → Retry automático

#### 3.6 Exclusão de Conta (2026-10-12, cancelamento síncrono desde 2026-10-12; limpeza movida para o Inngest em 2026-10-12)
- **Localização**: seção "Zona de risco" no final de `/dashboard/billing`, componente `DeleteAccountSection` (`src/components/dashboard/delete-account-section.tsx`)
- **Trigger do usuário**: botão "Excluir minha conta" → `AlertDialog` (Shadcn/Radix) pedindo confirmação explícita, com aviso de que vídeos/clipes e a assinatura serão apagados de verdade e a ação não tem volta
- **Server Action**: `requestAccountDeletion` (`src/actions/delete-account.ts`) — autentica o usuário (`makeAuthGateway().requireUserId()`) e, nesta ordem:
  1. Chama `CancelUserSubscriptionUseCase.execute({ userId })` (`src/application/use-cases/credits/cancel-user-subscription.use-case.ts`, via `makeCancelUserSubscriptionUseCase()`) — cancela a assinatura ativa na Stripe (`IPaymentGateway.cancelSubscription`) e marca `Subscription.status = "canceled"` no banco (reaproveita `ExpireSubscriptionUseCase` para a parte de créditos/status). **Síncrono**: a action espera a confirmação do Stripe antes de seguir.
  2. Só então pede ao Clerk para deletar o usuário (`makeAuthGateway().deleteUser(userId)`, SDK backend do Clerk).
  - Se o passo 1 falhar (ex.: Stripe fora do ar), o erro é propagado e o passo 2 **nunca** é executado — o usuário continua com a conta ativa (e pode tentar de novo), em vez de achar que cancelou e continuar sendo cobrado por causa de um webhook atrasado/perdido. A action não toca no restante do banco (vídeos/clipes/anonimização) diretamente.
- **Webhook `user.deleted` (só despacha)**: o webhook do Clerk (`src/app/api/webhooks/clerk/route.ts`), disparado pelo passo 2 acima (ou por qualquer outra via de exclusão, ex.: admin deletando o usuário direto no painel do Clerk), **não executa mais a limpeza diretamente** — desde 2026-10-12, ele só despacha `inngest.send({ name: "clerk/user.deleted", data: { userId } })` e responde 200 rápido (padrão correto para webhook + fila: confirmar recebimento, não conclusão). Se o próprio despacho falhar (ex.: Inngest fora do ar), responde 500 para o Clerk reentregar o webhook inteiro — nada foi processado ainda, então é seguro.
- **Rede de segurança de verdade (Inngest)**: a function `deleteUserAccount` (`src/inngest/functions.ts`), disparada pelo evento `clerk/user.deleted`, com `retries: 3` e cada sub-etapa em seu próprio `step.run` nomeado (retry granular — um passo já concluído com sucesso não é reexecutado quando outro falha e o Inngest tenta de novo; mesmo padrão de idempotência contra retries já usado em `processStripeWebhook`/`processSubscriptionEvent`):
  1. `step.run("cancel-subscription", ...)` — chama `CancelUserSubscriptionUseCase` de novo (idempotente — no-op se já cancelada pela action).
  2. `step.run("delete-storage-files", ...)` — chama `DeleteUserFilesFromStorageUseCase`: apaga todo `UploadedFile`/`Clip` do usuário do S3 (`IStorageGateway.deleteFile`, tolerante a objeto já ausente).
  3. `step.run("anonymize-user-and-delete-rows", ...)` — chama `AnonymizeUserAndDeleteRowsUseCase`: remove as linhas de `UploadedFile`/`Clip` do banco e, desde 2026-10-20, também os `BackendJob` do usuário (o `result` deles guarda a transcrição; `deleteByUserId`, na mesma transação), e **anonimiza** o `User` (`email` → `deleted-<userId>@anon.local`, `name`/`image` → `null`, `deletedAt` preenchido) — **nunca** remove a linha (preserva `CreditTransaction`/`Subscription` para auditoria), tudo na mesma transação (`IUnitOfWork`).
  - Job do backend em andamento no momento da exclusão (2026-10-20): quando o callback chega, o backend recebe **404** (job apagado) e nada é recriado; o pipeline daquele projeto cai no tempo limite e estorna o hold. Ressalva: um disparo que ocorra depois da exclusão recria o `BackendJob` (corrida rara, ver `RF-AUTH-06`).
  - `onFailure`: se os 3 retries se esgotarem, loga `logger.error("delete-user-account exhausted all retries", { userId, error })` (mesmo padrão de `processVideo`) — é o mecanismo de visibilidade (via Grafana/Loki) de que uma exclusão não terminou; não há canal de alerta automático (Slack/email) nesta versão, nem ação de compensação (diferente de `processVideo`, que devolve crédito reservado — aqui cada etapa já é idempotente, então um retry futuro resolve sozinho se a causa raiz for transitória).
  - `DeleteUserAccountUseCase` (`src/application/use-cases/users/delete-user-account.use-case.ts`) continua existindo como a composição de referência das 3 sub-etapas na ordem correta (reaproveitada pelos testes unitários e por qualquer chamador que precise do fluxo completo de uma vez, ex.: script administrativo), mas não é mais chamada pelo webhook — a function do Inngest chama as 3 sub-etapas diretamente, cada uma em seu `step.run`.
- **Pós-confirmação (client)**: ao `requestAccountDeletion()` resolver sem erro, `DeleteAccountSection` navega (`router.push("/")`) para a landing — a sessão Clerk deixará de ser válida assim que o usuário for removido do Clerk. Em caso de erro (cancelamento da Stripe OU exclusão no Clerk), exibe toast e mantém o usuário na página de billing, com a conta intacta.
- **Idempotência**: `CancelUserSubscriptionUseCase` é no-op sem assinatura ou com assinatura já `canceled`; reentregas do evento (ex.: retry do Inngest, ou o Clerk reentregando o webhook que despacha o evento de novo) para o mesmo `userId` já anonimizado não lançam erro — `AnonymizeUserAndDeleteRowsUseCase` trata usuário inexistente como no-op, e `DeleteUserFilesFromStorageUseCase`/`CancelUserSubscriptionUseCase` não encontram mais nada para apagar/cancelar.

---

## Componentes-chave Mapeados

| Componente | Arquivo | Responsabilidade |
|---|---|---|
| `Header` | `src/components/landing/header.tsx` | Nav landing, logo, CTA |
| `Footer` | `src/components/landing/footer.tsx` | Links legais, redes |
| `CreateProjectClient` | `src/components/dashboard/create-project-client.tsx` | Criar/editar projeto, opções dinâmicas, slice config |
| `RecentVideosClient` | `src/components/dashboard/recent-videos-client.tsx` | Polling de status, lista de vídeos |
| `ClipCard` | `src/components/clip-card.tsx` | Exibição de clipe individual; o selo no canto inferior direito do player mostra só a duração do corte (`mm:ss`/`h:mm:ss`, via `formatTimeInput`), nunca o intervalo de origem (este fica no `ClipDetailsModal`) |
| `ClipDetailsModal` | `src/components/clip-details-modal.tsx` | Detalhes completos do clipe |
| `ClipEditorModal` | `src/components/clip-editor-modal.tsx` | Editor de preset de legenda |
| `PricingToggleTabs` | `src/components/billing/pricing-toggle-tabs.tsx` | Monthly/Annual toggle |
| `ActiveSubscriptionCard` | `src/components/billing/active-subscription-card.tsx` | Card de assinatura ativa |
| `DeleteAccountSection` | `src/components/dashboard/delete-account-section.tsx` | Zona de risco: excluir conta (confirmação via `AlertDialog`) |
| `AppSidebar` | `src/components/dashboard/sidebar/app-sidebar.tsx` | Navegação lateral do dashboard. Itens definidos em `src/navigation/sidebar/sidebar-items.ts`: grupo **Geral** (Início `/dashboard`, Meus Projetos `/dashboard/projects`) e grupo **Configurações** (Assinatura `/dashboard/billing`). A busca do header (`search-dialog.tsx`) é derivada da mesma lista e agrupa pelos mesmos rótulos |
| `AccountSwitcher` | `src/components/dashboard/header/account-switcher.tsx` | Usuário logado, opções de conta |

---

## Rotas Mapeadas

| Rota | Arquivo | Descrição |
|---|---|---|
| `/` | `app/page.tsx` | Landing page |
| `/pricing` | `app/pricing/page.tsx` | Página de preços |
| `/terms` | `app/terms/page.tsx` | Termos de Serviço |
| `/privacy` | `app/privacy/page.tsx` | Política de Privacidade |
| `/refund` | `app/refund/page.tsx` | Política de Reembolso |
| `/contact` | `app/contact/page.tsx` | Formulário de contato |
| `/signup/[[...signup]]` | `app/signup/[[...signup]]/page.tsx` | Cadastro (Clerk) |
| `/login/[[...login]]` | `app/login/[[...login]]/page.tsx` | Login (Clerk) |
| `/` | `app/page.tsx` | Landing page |
| `/pricing` | `app/pricing/page.tsx` | Página de preços |
| `/terms` | `app/terms/page.tsx` | Termos de Serviço |
| `/privacy` | `app/privacy/page.tsx` | Política de Privacidade |
| `/refund` | `app/refund/page.tsx` | Política de Reembolso |
| `/contact` | `app/contact/page.tsx` | Formulário de contato |
| `/signup/[[...signup]]` | `app/signup/[[...signup]]/page.tsx` | Cadastro (Clerk) |
| `/login/[[...login]]` | `app/login/[[...login]]/page.tsx` | Login (Clerk) |
| `/sso-callback` | `app/sso-callback/page.tsx` | Callback de SSO (Google login) |
| `/dashboard` | `app/dashboard/page.tsx` | Dashboard principal (início, recent videos) |
| `/dashboard/new` | `app/dashboard/new/page.tsx` | Criar novo projeto |
| `/dashboard/projects` | `app/dashboard/projects/page.tsx` | Lista de projetos |
| `/dashboard/projects/[id]` | `app/dashboard/projects/[id]/page.tsx` | Detalhes do projeto (clipes gerados) |
| `/dashboard/projects/[id]/edit` | `app/dashboard/projects/[id]/edit/page.tsx` | Editar projeto (reprocessar) |
| `/dashboard/projects/[id]/add-clips` | `app/dashboard/projects/[id]/add-clips/page.tsx` | Adicionar mais cortes a um projeto do YouTube ou de upload direto já processado (2026-10-13; upload em 2026-10-20) |
| `/dashboard/billing` | `app/dashboard/billing/page.tsx` | Gerenciar billing e assinatura |
| `/api/youtube/info` | `app/api/youtube/info/route.ts` | Buscar metadata de vídeo YouTube |
| `/api/webhooks/stripe` | `app/api/webhooks/stripe/route.ts` | Webhook de eventos Stripe |
| `/api/webhooks/clerk` | `app/api/webhooks/clerk/route.ts` | Webhook de eventos Clerk |

---

## Referência Cruzada com Outros Documentos

Este documento é complementado por:

1. **`visao-dados-modelo-er.md`** — Modelo de dados (entidades User, UploadedFile, Clip, Subscription, CreditTransaction)
2. **`visao-fluxo-pagamento.md`** — Detalhe técnico de billing, webhook Stripe, carência de pagamento, créditos hold/consume/refund (a documentar)
3. **`visao-fluxo-processamento-video.md`** — Pipeline de vídeo, transcrição, detecção de falante, geração de legendas, renderização (a documentar)

---

## Notas Importantes

- **Upload Direto** (2026-10-19): a aba "Enviar arquivo" voltou à tela (seção 2.2.2). Validado em unitário e integração; sem e2e com navegador + serviços reais e sem bucket AWS real (ver checklist-go-live.md).
- **Conteúdo Legal**: Alguns placeholders `[A PREENCHER]` ainda existem em `/terms`, `/privacy`, `/refund`, `/contact`.
- **Checkpoint de Créditos**: Antes de enviar para processamento, o sistema verifica se `user.credits >= estimatedCost`. Se não, redireciona para billing.
- **Webhook Clerk**: Sincroniza novo usuário com `db.user` automaticamente ao cadastro.
- **Polling**: O frontend faz polling contínuo em `RecentVideosClient` enquanto vídeo está em `QUEUED` ou `PROCESSING`.
- **Deduplicação de Webhook**: `ProcessedWebhookEvent` previne double-processing de eventos Stripe/Clerk.
