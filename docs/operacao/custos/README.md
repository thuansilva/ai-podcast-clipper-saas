# Custos operacionais

Quanto custa manter o AI Podcast Clipper no ar, e a margem de cada plano.

| Arquivo | O que é |
|---|---|
| `premissas.yaml` | Fonte única dos números: planos (lidos do código), preços oficiais com fonte e data, consumo por job (medido ou estimado) e o cenário padrão |
| `simulador-custos.xlsx` | **Gerado.** Planilha com fórmulas: Painel, Cenário (alavancas editáveis), Mensal, Planos, Custo por Job, Comparativo de modos de download, Premissas |
| `relatorio-custos.md` | **Gerado.** Resumo do cenário padrão |
| `custos_op.xlsx` | Esboço original (antes do projeto mudar). Mantido como histórico |

## Como atualizar

- **Pelo agente:** peça ao `cost-analyst` (`.claude/agents/cost-analyst.md`) para "recalcular os custos". Ele sincroniza os valores do código, pesquisa os preços com mais de 30 dias nos sites oficiais, regenera e testa.
- **À mão:** edite `premissas.yaml` e rode:

```bash
python3 -m venv /tmp/custos-venv && /tmp/custos-venv/bin/pip install -q -r scripts/custos/requirements.txt
/tmp/custos-venv/bin/python scripts/custos/gerar_simulador.py
cd scripts/custos && /tmp/custos-venv/bin/python -m pytest -q -p no:cacheprovider
```

Para simular cenários sem regenerar, abra o `.xlsx` e mude a aba **Cenário**: tudo recalcula. Essas mudanças somem na próxima geração; para torná-las padrão, mude o `cenario` no YAML.

## Modelo, em resumo

- **Job automático** de D minutos: cobra ceil(D) créditos e gera até 5 clipes. GPU = carga dos modelos + transcrição × D + espera do Gemini + clipes × tempo por clipe + ocioso.
- **Job manual** de N cortes: cobra N × ceil(duração/60) créditos e baixa e transcreve só os trechos, sem Gemini.
- **Proxy (Decodo)** cobra os MB baixados do YouTube conforme o modo: `completo` (fluxo atual), `audio_trechos` (melhoria planejada) ou `upload` (sem proxy). O modo `upload` é um cenário: o upload direto está escondido na tela desde 2026-10-04 (ver o item aberto no checklist de go-live).
- **Franquias** (US$ 30 do Modal, 100 GB de egress do S3, planos grátis de Clerk, Inngest e Upstash) entram só na visão mensal.

As premissas com `status: estimado` (principalmente tempo de GPU e MB por minuto) são a maior incerteza. Cada uma diz em `como_medir` como trocá-la por uma medição.
