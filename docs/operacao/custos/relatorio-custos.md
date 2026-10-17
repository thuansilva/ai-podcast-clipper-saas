# Relatório de custos operacionais

> Gerado por `scripts/custos/gerar_simulador.py` a partir de `premissas.yaml` (premissas de 2026-10-16). Não edite à mão: rode o gerador ou chame o agente `cost-analyst`.

## Cenário

- Assinantes: Starter mensal: 20, Pro mensal: 10, Starter anual: 5, Pro anual: 3 (total 38)
- Cadastros grátis no mês: 100; uso dos créditos pagos 70,0%, dos de cadastro 50,0%
- Vídeo médio de 45 min; 80,0% dos créditos no modo automático; pedidos manuais de 3 cortes de 50 s
- Modo de download: `completo`; 100,0% pelo proxy; 50,0% de cartões internacionais

## Resultado do mês

| Linha | US$ | R$ |
|---|---:|---:|
| **Receita (MRR)** | US$ 694,50 | R$ 3.535,01 |
| Modal (GPU) | US$ 44,10 | R$ 224,45 |
| Gemini | US$ 4,32 | R$ 21,98 |
| Proxy Decodo | US$ 443,70 | R$ 2.258,43 |
| S3 egress | US$ 14,36 | R$ 73,11 |
| S3 armazenamento | US$ 6,84 | R$ 34,81 |
| S3 requisições | US$ 0,03 | R$ 0,13 |
| Vercel funções | US$ 0,00 | R$ 0,00 |
| Stripe | US$ 42,88 | R$ 218,28 |
| Vercel Pro | US$ 20,00 | R$ 101,80 |
| Neon Postgres | US$ 13,07 | R$ 66,53 |
| Clerk | US$ 0,00 | R$ 0,00 |
| Inngest | US$ 0,00 | R$ 0,00 |
| Upstash Redis | US$ 0,00 | R$ 0,00 |
| Domínio | US$ 1,25 | R$ 6,36 |
| **Custo total** | US$ 590,55 | R$ 3.005,88 |
| **Resultado** | US$ 103,95 | R$ 529,13 |

- Margem do mês: **15,0%**
- Ponto de equilíbrio: **8,9 assinantes** no mix atual (contribuição média de US$ 3,84 por assinante)
- Créditos usados: 5.855; jobs automáticos 104,1, manuais 390,3; egress do S3 259,6 GB

## Custo por job (bruto, sem franquias)

| Item | Automático | Manual |
|---|---:|---:|
| Créditos cobrados | 45 | 3 |
| Segundos de GPU | 410 | 205 |
| MB pelo proxy | 900 | 51 |
| Modal | US$ 0,2475 | US$ 0,1238 |
| Gemini | US$ 0,0415 | US$ 0,0000 |
| Proxy Decodo | US$ 3,5156 | US$ 0,1992 |
| S3 origem → Modal | US$ 0,0791 | US$ 0,0045 |
| S3 entrega de clipes | US$ 0,0396 | US$ 0,0237 |
| S3 armazenamento | US$ 0,0202 | US$ 0,0121 |
| S3 requisições | US$ 0,0001 | US$ 0,0000 |
| Vercel (função esperando) | US$ 0,0024 | US$ 0,0012 |
| **Total** | US$ 3,9460 | US$ 0,3646 |
| **Por crédito** | US$ 0,0877 | US$ 0,1215 |

## Margem por plano (por assinante/mês)

| Plano | Receita/mês | Receita por crédito | Custo dos créditos usados | Stripe | Contribuição | Margem |
|---|---:|---:|---:|---:|---:|---:|
| Starter mensal | US$ 15,00 | US$ 0,1000 | US$ 9,92 | US$ 1,03 | US$ 4,05 | 27,0% |
| Pro mensal | US$ 29,00 | US$ 0,0967 | US$ 19,84 | US$ 1,71 | US$ 7,46 | 25,7% |
| Starter anual | US$ 9,50 | US$ 0,0633 | US$ 9,92 | US$ 0,49 | US$ -0,90 | -9,5% |
| Pro anual | US$ 19,00 | US$ 0,0633 | US$ 19,84 | US$ 0,95 | US$ -1,78 | -9,4% |

## Custo por crédito por modo de download (job automático)

| Duração | completo | audio_trechos | upload |
|---:|---:|---:|---:|
| 5 min | US$ 0,1344 | US$ 0,1197 | US$ 0,0563 |
| 10 min | US$ 0,1081 | US$ 0,0629 | US$ 0,0300 |
| 30 min | US$ 0,0906 | US$ 0,0249 | US$ 0,0125 |
| 60 min | US$ 0,0862 | US$ 0,0154 | US$ 0,0081 |
| 90 min | US$ 0,0848 | US$ 0,0123 | US$ 0,0066 |
| 120 min | US$ 0,0840 | US$ 0,0107 | US$ 0,0059 |

Menor receita por crédito entre os planos: **US$ 0,0633** (planos anuais). Custo por crédito acima disso dá prejuízo no uso.

## Premissas estimadas (trocar por medição)

- `gpu_carga_modelos_s` = 45: Segundos de container por job carregando WhisperX large-v2, alinhamento e LR-ASD (cold start). Medir: Logs do Modal: tempo do início do container até o início da transcrição
- `gpu_transcricao_s_por_min` = 2: Segundos de GPU por minuto de áudio transcrito (WhisperX float16, batch 16, + alinhamento). Medir: core/transcription.py já loga a duração da transcrição; dividir pelos minutos do vídeo
- `gpu_espera_gemini_s` = 30: Segundos com o container (e a GPU) parado esperando a resposta do Gemini — também é cobrado. Medir: Diferença de timestamps antes/depois de identify_moments nos logs
- `gpu_por_clipe_s` = 45: Segundos por clipe: corte, LR-ASD, reframe vertical, legendas e upload. Medir: core/clip_pipeline.py e core/active_speaker_detection.py já logam durações por etapa
- `modal_cpu_cores` = 2: Cores físicos cobrados junto com a GPU (o Modal cobra o maior entre reservado e usado; main.py não define cpu=). Medir: Dashboard do Modal, aba de uso da função process_video
- `modal_mem_gib` = 16: GiB de memória cobrados junto com a GPU (main.py não define memory=). Medir: Dashboard do Modal
- `vercel_funcao_mem_gb` = 2: GB reservados pela função /api/inngest enquanto o step call-modal-gpu espera o Modal (padrão do Pro; a rota não configura memória). O tempo de espera usado é o tempo de GPU do job. Medir: Painel da Vercel, uso de Functions da rota /api/inngest
- `duracao_clipe_s` = 45: Duração média de um clipe (o prompt pede 30 a 60 s). Medir: Média de (endTime - startTime) na tabela Clip
- `tokens_input_por_min` = 2500: Tokens de entrada por minuto: a transcrição vai como JSON palavra a palavra com start/end (~150 palavras/min). Medir: usage_metadata.prompt_token_count da resposta do Gemini dividido pelos minutos
- `tokens_prompt_fixo` = 800: Tokens fixos do prompt (instruções + gênero). Medir: idem
- `tokens_output_por_video` = 3000: Tokens de saída por vídeo, incluindo thinking (o código não limita thinking_budget). Medir: usage_metadata.candidates_token_count + thoughts_token_count
- `mb_por_min_video` = 20: MB por minuto do vídeo baixado no format_spec atual (até 1080p, H.264/AAC). Medir: Teste do Decodo: bytes baixados / minutos do trecho
- `mb_por_min_audio` = 1: MB por minuto baixando só o áudio (bestaudio m4a ~128 kbps). Medir: Teste do Decodo
- `mb_por_clipe_final` = 30: Tamanho do clipe final vertical renderizado. Medir: Tamanho médio dos objetos em clips/ no S3
- `downloads_por_clipe` = 3: Quantas vezes cada clipe é assistido/baixado (egress do S3). Medir: Métricas de requisições GET do bucket
- `meses_clipes_armazenados` = 6: Clipes nunca expiram (clips/ é permanente); armazenamento acumulado ≈ clipes do mês × esse fator. Medir: Tamanho total do prefixo clips/ dividido pelo volume mensal
- `inngest_exec_por_job` = 8: Execuções do Inngest por job (1 por função + 1 por step). Medir: Painel do Inngest
- `upstash_cmd_por_usuario` = 200: Comandos de rate limit por usuário ativo no mês. Medir: Painel do Upstash
- `neon_cu_horas_mes` = 120: CU-horas por mês (0,25 CU ativo ~16 h/dia, com scale-to-zero). Medir: Painel do Neon
- `neon_storage_gb` = 1: GB de banco. Medir: Painel do Neon

## Fontes dos preços

- [Modal pricing (US$ 1,95/h)](https://modal.com/pricing) (2026-10-16)
- [Gemini API pricing — 2.5 Flash, tier pago padrão](https://ai.google.dev/gemini-api/docs/pricing) (2026-10-16)
- [AWS docs, exemplo de custo com preço us-east-1](https://docs.aws.amazon.com/solutions/latest/live-streaming-on-aws-with-amazon-s3/cost-example-1.html) (2026-10-16)
- [AWS (exemplos de custo); faixa us-east-1 não confirmada na tabela oficial — conferir no AWS Pricing Calculator](https://aws.amazon.com/s3/pricing/) (2026-10-16)
- [Decodo — PAYG US$ 4/GB; planos mensais de US$ 3,75/GB (3 GB) a US$ 2,75/GB (100 GB); 2 US$/GB só em 1 TB](https://decodo.com/proxies/residential-proxies/pricing) (2026-10-16)
- [Stripe pricing](https://stripe.com/pricing) (2026-10-16)
- [Stripe Billing pricing](https://stripe.com/billing/pricing) (2026-10-16)
- [Vercel Pro plan](https://vercel.com/docs/plans/pro-plan) (2026-10-16)
- [Vercel Fluid compute pricing — memória é cobrada a vida toda da instância, inclusive esperando I/O](https://vercel.com/docs/functions/usage-and-pricing) (2026-10-17)
- [Neon (páginas oficiais de FAQ/guia; conferir neon.com/pricing)](https://neon.com/guides/neon-launch-plan-vs-supabase-pro-plan) (2026-10-16)
- [Neon (idem)](https://neon.com/faqs/best-managed-postgres-databases-pay-per-use) (2026-10-16)
- [Clerk — preços por MRU após reestruturação de fev/2026; conferir se o Hobby cobre os recursos usados em produção](https://clerk.com/pricing) (2026-10-16)
- [Inngest pricing](https://www.inngest.com/pricing) (2026-10-16)
- [Upstash Redis pricing](https://upstash.com/pricing/redis) (2026-10-16)
