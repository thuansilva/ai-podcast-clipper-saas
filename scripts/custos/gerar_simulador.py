"""Gera o simulador de custos operacionais a partir de `premissas.yaml`.

Saídas (em docs/operacao/custos/):
- simulador-custos.xlsx: planilha com fórmulas (toda conta referencia a aba
  Premissas ou Cenário; nada de resultado digitado à mão) e gráficos.
- relatorio-custos.md: resumo do cenário principal, calculado pelo mesmo
  modelo em Python (`Modelo`), que também serve de gabarito para o teste.

Uso:
    python scripts/custos/gerar_simulador.py [--premissas CAMINHO] [--saida DIR]

Modelo de custo (resumo):
- Job automático de D minutos: cobra ceil(D) créditos, gera até
  `clipes_por_video_auto` clipes. GPU = carga + transcrição*D + espera do
  Gemini + clipes*tempo_por_clipe + ocioso.
- Job manual de N cortes de c segundos: cobra N*ceil(c/60) créditos, baixa e
  transcreve só os trechos, sem Gemini.
- Proxy (Decodo) cobra os MB baixados do YouTube conforme o modo de download:
  completo | audio_trechos | upload (upload não passa pelo proxy).
- Franquias (Modal US$ 30, 100 GB de egress, Inngest/Clerk/Upstash grátis)
  só entram na visão mensal.
"""

from __future__ import annotations

import argparse
import math
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import yaml
from openpyxl import Workbook
from openpyxl.chart import BarChart, Reference
from openpyxl.comments import Comment
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation

RAIZ = Path(__file__).resolve().parents[2]
PREMISSAS_PADRAO = RAIZ / "docs" / "operacao" / "custos" / "premissas.yaml"
SAIDA_PADRAO = RAIZ / "docs" / "operacao" / "custos"

MODOS = ["completo", "audio_trechos", "upload"]
DURACOES_COMPARATIVO = [5, 10, 30, 60, 90, 120]

# ---------------------------------------------------------------- estilo
FONTE = "Arial"
AZUL_INPUT = "0000FF"
VERDE_LINK = "008000"
COR_TITULO = "0F162A"
COR_CABECALHO = "1E3989"
COR_TOTAL = "E1E8EF"
AMARELO = "FFF2CC"
CINZA = "F6F8FA"

F_USD = '$#,##0.00;($#,##0.00);"-"'
F_USD4 = '$#,##0.0000;($#,##0.0000);"-"'
F_BRL = '"R$ "#,##0.00;("R$ "#,##0.00);"-"'
F_PCT = '0.0%;(0.0%);"-"'
F_NUM = '#,##0;(#,##0);"-"'
F_NUM2 = '#,##0.00;(#,##0.00);"-"'

borda = Border(bottom=Side(style="thin", color="D0D7DE"))


def _font(**kw: Any) -> Font:
    return Font(name=FONTE, **kw)


def titulo(ws, texto: str, sub: str | None = None, largura: int = 8) -> int:
    ws["A1"] = texto
    ws["A1"].font = _font(bold=True, size=14, color="FFFFFF")
    ws["A1"].fill = PatternFill("solid", fgColor=COR_TITULO)
    ws.merge_cells(start_row=1, start_column=1, end_row=1, end_column=largura)
    ws.row_dimensions[1].height = 24
    if sub:
        ws["A2"] = sub
        ws["A2"].font = _font(italic=True, size=9, color="465469")
        ws.merge_cells(start_row=2, start_column=1, end_row=2, end_column=largura)
    return 4


def cabecalho(ws, linha: int, textos: list[str]) -> None:
    for i, t in enumerate(textos, start=1):
        c = ws.cell(row=linha, column=i, value=t)
        c.font = _font(bold=True, color="FFFFFF")
        c.fill = PatternFill("solid", fgColor=COR_CABECALHO)
        c.alignment = Alignment(wrap_text=True, vertical="center")
    ws.row_dimensions[linha].height = 30


def secao(ws, linha: int, texto: str, largura: int = 8) -> None:
    c = ws.cell(row=linha, column=1, value=texto)
    c.font = _font(bold=True, color=COR_TITULO, size=11)
    for col in range(1, largura + 1):
        ws.cell(row=linha, column=col).fill = PatternFill("solid", fgColor=COR_TOTAL)


def larguras(ws, valores: list[int]) -> None:
    for i, w in enumerate(valores, start=1):
        ws.column_dimensions[get_column_letter(i)].width = w


def ref(aba: str, celula: str) -> str:
    """Referência absoluta entre abas, sempre com o nome entre aspas."""
    col = "".join(ch for ch in celula if ch.isalpha())
    lin = "".join(ch for ch in celula if ch.isdigit())
    return f"'{aba}'!${col}${lin}"


# ---------------------------------------------------------------- premissas
def carregar_premissas(caminho: Path) -> dict:
    with caminho.open(encoding="utf-8") as fh:
        return yaml.safe_load(fh)


def _valores(prem: dict) -> dict[str, float]:
    """Achata premissas em {chave: valor numérico}."""
    v: dict[str, Any] = {"usd_brl": prem["cambio"]["usd_brl"]["valor"]}
    for grupo in ("precos", "consumo"):
        for k, item in prem[grupo].items():
            v[k] = item["valor"]
    v["clipes_por_video_auto"] = prem["regras_produto"]["clipes_por_video_auto"]["valor"]
    v["creditos_cadastro"] = prem["regras_produto"]["creditos_cadastro"]["valor"]
    return v


# ---------------------------------------------------------------- modelo Python
@dataclass
class Modelo:
    """Mesmo cálculo da planilha, em Python (relatório + gabarito do teste)."""

    prem: dict
    v: dict = field(init=False)

    def __post_init__(self) -> None:
        self.v = _valores(self.prem)
        self.c = self.prem["cenario"]

    # -- taxas
    def taxa_modal_s(self) -> float:
        v = self.v
        return v["modal_l40s_s"] + v["modal_cpu_core_s"] * v["modal_cpu_cores"] + v["modal_mem_gib_s"] * v["modal_mem_gib"]

    def _custos_comuns(self, gpu_s: float, mb_download: float, mb_origem: float, clipes: float) -> dict:
        v, c = self.v, self.c
        mb_clipes = clipes * v["mb_por_clipe_final"]
        return {
            "gpu_s": gpu_s,
            "modal": gpu_s * self.taxa_modal_s(),
            "mb_download": mb_download,
            "proxy": mb_download / 1024 * v["decodo_gb"] * c["pct_downloads_com_proxy"],
            "mb_origem": mb_origem,
            "s3_origem": mb_origem / 1024 * v["s3_egress_gb"] * c["s3_para_modal_cobra_egress"],
            "mb_clipes": mb_clipes,
            "s3_egress_clipes": mb_clipes * v["downloads_por_clipe"] / 1024 * v["s3_egress_gb"],
            "s3_storage_mes": mb_clipes / 1024 * v["s3_storage_gb_mes"] * v["meses_clipes_armazenados"],
            "s3_requests": (clipes * 2 + 3) * v["s3_put_1k"] / 1000 + clipes * v["downloads_por_clipe"] * v["s3_get_1k"] / 1000,
            "vercel": gpu_s * v["vercel_funcao_mem_gb"] / 3600 * v["vercel_mem_gb_hora"],
        }

    @staticmethod
    def _fechar(d: dict, creditos: float) -> dict:
        d["total"] = (
            d["modal"] + d["gemini"] + d["proxy"] + d["s3_origem"] + d["s3_egress_clipes"] + d["s3_storage_mes"] + d["s3_requests"] + d["vercel"]
        )
        d["creditos"] = creditos
        d["por_credito"] = d["total"] / creditos if creditos else 0
        return d

    def job_auto(self, duracao_min: float, modo: str) -> dict:
        v = self.v
        clipes = v["clipes_por_video_auto"]
        gpu_s = (
            v["gpu_carga_modelos_s"]
            + v["gpu_transcricao_s_por_min"] * duracao_min
            + v["gpu_espera_gemini_s"]
            + clipes * v["gpu_por_clipe_s"]
            + v["gpu_ocioso_s"]
        )
        if modo == "completo":
            mb_dl = v["mb_por_min_video"] * duracao_min
        elif modo == "audio_trechos":
            mb_dl = v["mb_por_min_audio"] * duracao_min + clipes * (v["duracao_clipe_s"] + 2 * v["margem_trecho_s"]) / 60 * v["mb_por_min_video"]
        else:
            mb_dl = 0.0
        mb_origem = mb_dl if modo == "audio_trechos" else v["mb_por_min_video"] * duracao_min
        d = self._custos_comuns(gpu_s, mb_dl, mb_origem, clipes)
        d["gemini"] = ((v["tokens_input_por_min"] * duracao_min + v["tokens_prompt_fixo"]) * v["gemini_input_1m"] + v["tokens_output_por_video"] * v["gemini_output_1m"]) / 1e6
        d["clipes"] = clipes
        return self._fechar(d, max(1, math.ceil(duracao_min)))

    def job_manual(self, n_cortes: float, corte_s: float, duracao_video_min: float, modo: str) -> dict:
        v = self.v
        minutos_trechos = n_cortes * (corte_s + 2 * v["margem_trecho_s"]) / 60
        gpu_s = v["gpu_carga_modelos_s"] + v["gpu_transcricao_s_por_min"] * minutos_trechos + n_cortes * v["gpu_por_clipe_s"] + v["gpu_ocioso_s"]
        mb_dl = 0.0 if modo == "upload" else v["mb_por_min_video"] * minutos_trechos
        mb_origem = v["mb_por_min_video"] * duracao_video_min if modo == "upload" else mb_dl
        d = self._custos_comuns(gpu_s, mb_dl, mb_origem, n_cortes)
        d["gemini"] = 0.0
        d["clipes"] = n_cortes
        return self._fechar(d, n_cortes * max(1, math.ceil(corte_s / 60)))

    # -- visão mensal do cenário
    def planos(self) -> list[dict]:
        c, v = self.c, self.v
        auto = self.job_auto(c["duracao_media_video_min"], c["modo_download"])
        manual = self.job_manual(c["cortes_por_job_manual"], c["duracao_corte_manual_s"], c["duracao_media_video_min"], c["modo_download"])
        cpc = c["pct_creditos_auto"] * auto["por_credito"] + (1 - c["pct_creditos_auto"]) * manual["por_credito"]
        taxa_stripe = v["stripe_pct"] + v["stripe_billing_pct"] + c["pct_clientes_internacionais"] * (v["stripe_intl_pct"] + v["stripe_conversao_pct"])
        out = []
        for p in self.prem["planos"]:
            receita_mes = p["preco_por_cobranca"] / p["meses_por_cobranca"]
            creditos_mes = p["creditos_por_cobranca"] / p["meses_por_cobranca"]
            stripe_mes = (p["preco_por_cobranca"] * taxa_stripe + v["stripe_fixo"]) / p["meses_por_cobranca"]
            custo_creditos = creditos_mes * c["utilizacao_creditos"] * cpc
            contrib = receita_mes - custo_creditos - stripe_mes
            out.append(
                {
                    **p,
                    "assinantes": c["assinantes"].get(p["id"], 0),
                    "receita_mes": receita_mes,
                    "creditos_mes": creditos_mes,
                    "receita_por_credito": receita_mes / creditos_mes,
                    "custo_por_credito": cpc,
                    "custo_creditos_mes": custo_creditos,
                    "stripe_mes": stripe_mes,
                    "contribuicao_mes": contrib,
                    "margem_pct": contrib / receita_mes if receita_mes else 0,
                }
            )
        return out

    def mensal(self) -> dict:
        c, v = self.c, self.v
        planos = self.planos()
        auto = self.job_auto(c["duracao_media_video_min"], c["modo_download"])
        manual = self.job_manual(c["cortes_por_job_manual"], c["duracao_corte_manual_s"], c["duracao_media_video_min"], c["modo_download"])
        assinantes = sum(p["assinantes"] for p in planos)
        receita = sum(p["assinantes"] * p["receita_mes"] for p in planos)
        cred_vendidos = sum(p["assinantes"] * p["creditos_mes"] for p in planos)
        cred_usados = cred_vendidos * c["utilizacao_creditos"] + c["cadastros_gratis_mes"] * v["creditos_cadastro"] * c["utilizacao_creditos_cadastro"]
        jobs_auto = cred_usados * c["pct_creditos_auto"] / auto["creditos"]
        jobs_manual = cred_usados * (1 - c["pct_creditos_auto"]) / manual["creditos"]
        jobs = jobs_auto + jobs_manual

        def soma(k: str) -> float:
            return jobs_auto * auto[k] + jobs_manual * manual[k]

        modal_bruto = soma("modal")
        egress_gb = (
            jobs_auto * (auto["mb_origem"] * c["s3_para_modal_cobra_egress"] + auto["mb_clipes"] * v["downloads_por_clipe"])
            + jobs_manual * (manual["mb_origem"] * c["s3_para_modal_cobra_egress"] + manual["mb_clipes"] * v["downloads_por_clipe"])
        ) / 1024
        mru = assinantes + c["cadastros_gratis_mes"]
        execucoes = jobs * v["inngest_exec_por_job"]
        var = {
            "Modal (GPU)": max(0.0, modal_bruto - v["modal_credito_mensal"]),
            "Gemini": soma("gemini"),
            "Proxy Decodo": soma("proxy"),
            "S3 egress": max(0.0, egress_gb - v["s3_egress_gratis_gb"]) * v["s3_egress_gb"],
            "S3 armazenamento": soma("s3_storage_mes"),
            "S3 requisições": soma("s3_requests"),
            "Vercel funções": max(0.0, soma("vercel") - v["vercel_credito_uso"]),
        }
        stripe = sum(p["assinantes"] * p["stripe_mes"] for p in planos)
        fixos = {
            "Vercel Pro": v["vercel_pro_mes"],
            "Neon Postgres": v["neon_cu_horas_mes"] * v["neon_cu_hora"] + v["neon_storage_gb"] * v["neon_storage_gb_mes"],
            "Clerk": (v["clerk_pro_mes"] + (mru - v["clerk_mru_gratis"]) * v["clerk_mru_excedente"]) if mru > v["clerk_mru_gratis"] else 0.0,
            "Inngest": v["inngest_pro_mes"] if execucoes > v["inngest_exec_gratis"] else 0.0,
            "Upstash Redis": max(0.0, mru * v["upstash_cmd_por_usuario"] - v["upstash_cmd_gratis"]) / 100000 * v["upstash_100k_cmd"],
            "Domínio": v["dominio_ano"] / 12,
        }
        total_var = sum(var.values())
        total_fixo = sum(fixos.values())
        resultado = receita - total_var - stripe - total_fixo
        contrib_media = (sum(p["assinantes"] * p["contribuicao_mes"] for p in planos) / assinantes) if assinantes else 0
        return {
            "assinantes": assinantes,
            "receita": receita,
            "creditos_vendidos": cred_vendidos,
            "creditos_usados": cred_usados,
            "jobs_auto": jobs_auto,
            "jobs_manual": jobs_manual,
            "modal_bruto": modal_bruto,
            "egress_gb": egress_gb,
            "mru": mru,
            "execucoes": execucoes,
            "variaveis": var,
            "stripe": stripe,
            "fixos": fixos,
            "total_variavel": total_var,
            "total_fixo": total_fixo,
            "custo_total": total_var + stripe + total_fixo,
            "resultado": resultado,
            "margem_pct": resultado / receita if receita else 0,
            "contrib_media": contrib_media,
            "break_even": (total_fixo / contrib_media) if contrib_media > 0 else None,
            "usd_brl": v["usd_brl"],
        }


# ---------------------------------------------------------------- planilha
class Construtor:
    def __init__(self, prem: dict):
        self.prem = prem
        self.wb = Workbook()
        self.P: dict[str, str] = {}  # chave -> ref na aba Premissas
        self.C: dict[str, str] = {}  # chave -> ref na aba Cenário
        self.celulas: dict[str, str] = {}  # nome -> ref (para teste/relatório)

    # -- aba Premissas
    def aba_premissas(self) -> None:
        ws = self.wb.create_sheet("Premissas")
        linha = titulo(ws, "PREMISSAS — preços oficiais e consumo por job", "Edite só as células azuis. Amarelo = valor estimado, trocar por medição. Fonte e data de cada número ao lado.", 7)
        cabecalho(ws, linha, ["Chave", "Descrição / unidade", "Valor", "Status", "Fonte", "URL", "Data"])
        linha += 1

        def item(chave: str, desc: str, valor: Any, status: str, fonte: str, url: str = "", data: str = "", fmt: str = F_NUM2) -> None:
            nonlocal linha
            ws.cell(row=linha, column=1, value=chave).font = _font(size=9, color="465469")
            ws.cell(row=linha, column=2, value=desc).font = _font()
            c = ws.cell(row=linha, column=3, value=valor)
            c.font = _font(color=AZUL_INPUT, bold=True)
            c.number_format = fmt
            if status == "estimado":
                c.fill = PatternFill("solid", fgColor=AMARELO)
            ws.cell(row=linha, column=4, value=status).font = _font(size=9)
            ws.cell(row=linha, column=5, value=fonte).font = _font(size=9)
            ws.cell(row=linha, column=6, value=url).font = _font(size=9, color="1E3989", underline="single" if url else None)
            ws.cell(row=linha, column=7, value=data).font = _font(size=9)
            for col in range(1, 8):
                ws.cell(row=linha, column=col).border = borda
                ws.cell(row=linha, column=col).alignment = Alignment(wrap_text=True, vertical="top")
            self.P[chave] = ref("Premissas", f"C{linha}")
            linha += 1

        secao(ws, linha, "Câmbio", 7)
        linha += 1
        cb = self.prem["cambio"]["usd_brl"]
        item("usd_brl", "Dólar comercial (R$ por US$)", cb["valor"], "preço", cb["fonte"], cb.get("url", ""), cb["data"], "0.0000")

        secao(ws, linha, "Regras do produto (lidas do código)", 7)
        linha += 1
        rp = self.prem["regras_produto"]
        item("clipes_por_video_auto", "Clipes por vídeo no modo automático", rp["clipes_por_video_auto"]["valor"], "codigo", rp["clipes_por_video_auto"]["fonte"], fmt=F_NUM)
        item("creditos_cadastro", "Créditos grátis no cadastro", rp["creditos_cadastro"]["valor"], "codigo", rp["creditos_cadastro"]["fonte"], fmt=F_NUM)

        secao(ws, linha, "Preços unitários", 7)
        linha += 1
        for k, it in self.prem["precos"].items():
            if "pct" in k:
                fmt = F_PCT
            elif it["valor"] < 0.01:
                fmt = "$#,##0.000000"
            else:
                fmt = F_NUM if it["valor"] >= 1000 else F_USD4
            item(k, it["unidade"], it["valor"], "preço", it["fonte"], it.get("url", ""), it["data"], fmt)

        secao(ws, linha, "Consumo por job", 7)
        linha += 1
        for k, it in self.prem["consumo"].items():
            desc = it["descricao"] + (f" — medir: {it['como_medir']}" if it["status"] == "estimado" else "")
            item(k, desc, it["valor"], it["status"], it.get("como_medir", "") if it["status"] != "estimado" else "estimativa", fmt=F_NUM2)
        larguras(ws, [24, 60, 14, 10, 50, 38, 11])
        ws.freeze_panes = "A5"

    # -- aba Cenário
    def aba_cenario(self) -> None:
        ws = self.wb.create_sheet("Cenário", 0)
        c = self.prem["cenario"]
        linha = titulo(ws, "CENÁRIO — alavancas do mês simulado", "Mude os valores azuis; todas as outras abas recalculam.", 4)
        cabecalho(ws, linha, ["Alavanca", "Descrição", "Valor", "Unidade"])
        linha += 1

        def alav(chave: str, desc: str, valor: Any, unidade: str, fmt: str = F_NUM) -> None:
            nonlocal linha
            ws.cell(row=linha, column=1, value=chave).font = _font(size=9, color="465469")
            ws.cell(row=linha, column=2, value=desc).font = _font()
            cel = ws.cell(row=linha, column=3, value=valor)
            cel.font = _font(color=AZUL_INPUT, bold=True)
            cel.fill = PatternFill("solid", fgColor=AMARELO)
            cel.number_format = fmt
            ws.cell(row=linha, column=4, value=unidade).font = _font(size=9)
            for col in range(1, 5):
                ws.cell(row=linha, column=col).border = borda
            self.C[chave] = ref("Cenário", f"C{linha}")
            linha += 1

        secao(ws, linha, "Base de clientes", 4)
        linha += 1
        for p in self.prem["planos"]:
            alav(f"assinantes_{p['id']}", f"Assinantes {p['nome']}", c["assinantes"].get(p["id"], 0), "assinantes")
        alav("cadastros_gratis_mes", "Cadastros novos por mês (cada um ganha créditos grátis)", c["cadastros_gratis_mes"], "usuários")
        secao(ws, linha, "Uso", 4)
        linha += 1
        alav("utilizacao_creditos", "Uso dos créditos pagos", c["utilizacao_creditos"], "% dos créditos", F_PCT)
        alav("utilizacao_creditos_cadastro", "Uso dos créditos grátis de cadastro", c["utilizacao_creditos_cadastro"], "% dos créditos", F_PCT)
        alav("duracao_media_video_min", "Duração média do vídeo (modo automático)", c["duracao_media_video_min"], "minutos")
        alav("pct_creditos_auto", "Créditos gastos no modo automático (resto = manual)", c["pct_creditos_auto"], "% dos créditos", F_PCT)
        alav("cortes_por_job_manual", "Cortes por pedido manual", c["cortes_por_job_manual"], "cortes")
        alav("duracao_corte_manual_s", "Duração de cada corte manual", c["duracao_corte_manual_s"], "segundos")
        secao(ws, linha, "Download e pagamento", 4)
        linha += 1
        alav("modo_download", "Modo de download: completo | audio_trechos | upload", c["modo_download"], "modo", "@")
        dv = DataValidation(type="list", formula1='"' + ",".join(MODOS) + '"', allow_blank=False)
        ws.add_data_validation(dv)
        dv.add(self.C["modo_download"].split("!")[1].replace("$", ""))
        alav("pct_downloads_com_proxy", "Downloads do YouTube que passam pelo proxy", c["pct_downloads_com_proxy"], "%", F_PCT)
        alav("pct_clientes_internacionais", "Clientes com cartão internacional", c["pct_clientes_internacionais"], "%", F_PCT)
        alav("s3_para_modal_cobra_egress", "Cobrar egress do S3 ao baixar a origem no Modal (1 = sim)", c["s3_para_modal_cobra_egress"], "0/1")
        larguras(ws, [30, 58, 16, 16])
        ws.freeze_panes = "A5"

    # -- fórmulas por job (reutilizadas no Comparativo)
    def f_taxa_modal(self) -> str:
        P = self.P
        return f"({P['modal_l40s_s']}+{P['modal_cpu_core_s']}*{P['modal_cpu_cores']}+{P['modal_mem_gib_s']}*{P['modal_mem_gib']})"

    def f_auto(self, d: str, m: str) -> dict[str, str]:
        P, C = self.P, self.C
        clip = P["clipes_por_video_auto"]
        mb_dl = (
            f'IF({m}="completo",{P["mb_por_min_video"]}*{d},'
            f'IF({m}="audio_trechos",{P["mb_por_min_audio"]}*{d}+{clip}*({P["duracao_clipe_s"]}+2*{P["margem_trecho_s"]})/60*{P["mb_por_min_video"]},0))'
        )
        mb_origem = f'IF({m}="audio_trechos",{mb_dl},{P["mb_por_min_video"]}*{d})'
        mb_clipes = f"({clip}*{P['mb_por_clipe_final']})"
        gpu_s = f"({P['gpu_carga_modelos_s']}+{P['gpu_transcricao_s_por_min']}*{d}+{P['gpu_espera_gemini_s']}+{clip}*{P['gpu_por_clipe_s']}+{P['gpu_ocioso_s']})"
        return {
            "creditos": f"MAX(1,ROUNDUP({d},0))",
            "clipes": f"{clip}",
            "gpu_s": gpu_s,
            "modal": f"{gpu_s}*{self.f_taxa_modal()}",
            "gemini": f"(({P['tokens_input_por_min']}*{d}+{P['tokens_prompt_fixo']})*{P['gemini_input_1m']}+{P['tokens_output_por_video']}*{P['gemini_output_1m']})/1000000",
            "mb_download": mb_dl,
            "proxy": f"({mb_dl})/1024*{P['decodo_gb']}*{C['pct_downloads_com_proxy']}",
            "mb_origem": mb_origem,
            "s3_origem": f"({mb_origem})/1024*{P['s3_egress_gb']}*{C['s3_para_modal_cobra_egress']}",
            "mb_clipes": mb_clipes,
            "s3_egress_clipes": f"{mb_clipes}*{P['downloads_por_clipe']}/1024*{P['s3_egress_gb']}",
            "s3_storage_mes": f"{mb_clipes}/1024*{P['s3_storage_gb_mes']}*{P['meses_clipes_armazenados']}",
            "s3_requests": f"({clip}*2+3)*{P['s3_put_1k']}/1000+{clip}*{P['downloads_por_clipe']}*{P['s3_get_1k']}/1000",
            "vercel": f"{gpu_s}*{P['vercel_funcao_mem_gb']}/3600*{P['vercel_mem_gb_hora']}",
        }

    def f_manual(self, n: str, cs: str, dvideo: str, m: str) -> dict[str, str]:
        P, C = self.P, self.C
        min_tr = f"({n}*({cs}+2*{P['margem_trecho_s']})/60)"
        mb_dl = f'IF({m}="upload",0,{P["mb_por_min_video"]}*{min_tr})'
        mb_origem = f'IF({m}="upload",{P["mb_por_min_video"]}*{dvideo},{mb_dl})'
        mb_clipes = f"({n}*{P['mb_por_clipe_final']})"
        gpu_s = f"({P['gpu_carga_modelos_s']}+{P['gpu_transcricao_s_por_min']}*{min_tr}+{n}*{P['gpu_por_clipe_s']}+{P['gpu_ocioso_s']})"
        return {
            "creditos": f"{n}*MAX(1,ROUNDUP({cs}/60,0))",
            "clipes": n,
            "gpu_s": gpu_s,
            "modal": f"{gpu_s}*{self.f_taxa_modal()}",
            "gemini": "0",
            "mb_download": mb_dl,
            "proxy": f"({mb_dl})/1024*{P['decodo_gb']}*{C['pct_downloads_com_proxy']}",
            "mb_origem": mb_origem,
            "s3_origem": f"({mb_origem})/1024*{P['s3_egress_gb']}*{C['s3_para_modal_cobra_egress']}",
            "mb_clipes": mb_clipes,
            "s3_egress_clipes": f"{mb_clipes}*{P['downloads_por_clipe']}/1024*{P['s3_egress_gb']}",
            "s3_storage_mes": f"{mb_clipes}/1024*{P['s3_storage_gb_mes']}*{P['meses_clipes_armazenados']}",
            "s3_requests": f"({n}*2+3)*{P['s3_put_1k']}/1000+{n}*{P['downloads_por_clipe']}*{P['s3_get_1k']}/1000",
            "vercel": f"{gpu_s}*{P['vercel_funcao_mem_gb']}/3600*{P['vercel_mem_gb_hora']}",
        }

    # -- aba Custo por Job
    def aba_job(self) -> None:
        ws = self.wb.create_sheet("Custo por Job")
        C = self.C
        linha = titulo(ws, "CUSTO POR JOB — automático e manual, no cenário atual", "Valores brutos por job, sem franquias mensais (Modal US$ 30, 100 GB de egress). Clipes ficam armazenados: o armazenamento conta os meses acumulados.", 4)
        cabecalho(ws, linha, ["Item", "Job automático", "Job manual", "Unidade / observação"])
        linha += 1
        auto = self.f_auto(C["duracao_media_video_min"], C["modo_download"])
        manual = self.f_manual(C["cortes_por_job_manual"], C["duracao_corte_manual_s"], C["duracao_media_video_min"], C["modo_download"])
        itens = [
            ("creditos", "Créditos cobrados", F_NUM, "1 por minuto ou fração"),
            ("clipes", "Clipes gerados", F_NUM, ""),
            ("gpu_s", "Segundos de container com GPU", F_NUM, "L40S + CPU + memória"),
            ("mb_download", "MB baixados do YouTube (proxy)", F_NUM, "0 no modo upload"),
            ("mb_origem", "MB da origem lidos do S3 pelo Modal", F_NUM, ""),
            ("mb_clipes", "MB de clipes gerados", F_NUM, ""),
            ("modal", "Modal (GPU)", F_USD4, "US$"),
            ("gemini", "Gemini", F_USD4, "US$ (manual não usa)"),
            ("proxy", "Proxy Decodo", F_USD4, "US$"),
            ("s3_origem", "S3: origem para o Modal", F_USD4, "US$ (egress)"),
            ("s3_egress_clipes", "S3: entrega dos clipes", F_USD4, "US$ (egress)"),
            ("s3_storage_mes", "S3: armazenamento dos clipes", F_USD4, "US$/mês acumulado"),
            ("s3_requests", "S3: requisições", F_USD4, "US$"),
            ("vercel", "Vercel: função esperando o Modal", F_USD4, "US$ (memória reservada)"),
        ]
        for chave, rotulo, fmt, obs in itens:
            ws.cell(row=linha, column=1, value=rotulo).font = _font()
            for col, f in ((2, auto), (3, manual)):
                cel = ws.cell(row=linha, column=col, value=f"={f[chave]}")
                cel.number_format = fmt
                cel.font = _font()
            ws.cell(row=linha, column=4, value=obs).font = _font(size=9, color="465469")
            self.celulas[f"auto_{chave}"] = ref("Custo por Job", f"B{linha}")
            self.celulas[f"manual_{chave}"] = ref("Custo por Job", f"C{linha}")
            linha += 1
        n_custos = sum(1 for _, _, fmt, _ in itens if fmt == F_USD4)
        custo_ini = linha - n_custos  # os últimos itens (formato US$) são os custos do job
        ws.cell(row=linha, column=1, value="Custo total do job").font = _font(bold=True)
        for col in ("B", "C"):
            cel = ws[f"{col}{linha}"]
            cel.value = f"=SUM({col}{custo_ini}:{col}{linha - 1})"
            cel.number_format = F_USD4
            cel.font = _font(bold=True)
            cel.fill = PatternFill("solid", fgColor=COR_TOTAL)
        self.celulas["auto_total"] = ref("Custo por Job", f"B{linha}")
        self.celulas["manual_total"] = ref("Custo por Job", f"C{linha}")
        linha += 1
        ws.cell(row=linha, column=1, value="Custo por crédito").font = _font(bold=True)
        lc = linha - 1
        lcred = 5
        for col in ("B", "C"):
            cel = ws[f"{col}{linha}"]
            cel.value = f"=IF({col}{lcred}>0,{col}{lc}/{col}{lcred},0)"
            cel.number_format = F_USD4
            cel.font = _font(bold=True, color="0C5933")
            cel.fill = PatternFill("solid", fgColor="ECF7F1")
        self.celulas["auto_por_credito"] = ref("Custo por Job", f"B{linha}")
        self.celulas["manual_por_credito"] = ref("Custo por Job", f"C{linha}")
        linha += 2
        ws.cell(row=linha, column=1, value="Custo por crédito ponderado (mix auto/manual)").font = _font(bold=True)
        cel = ws.cell(row=linha, column=2, value=f"={C['pct_creditos_auto']}*{self.celulas['auto_por_credito']}+(1-{C['pct_creditos_auto']})*{self.celulas['manual_por_credito']}")
        cel.number_format = F_USD4
        cel.font = _font(bold=True)
        self.celulas["custo_por_credito_ponderado"] = ref("Custo por Job", f"B{linha}")
        larguras(ws, [44, 18, 18, 34])

    # -- aba Planos
    def aba_planos(self) -> None:
        ws = self.wb.create_sheet("Planos")
        P, C = self.P, self.C
        linha = titulo(ws, "PLANOS — receita, custo e margem por assinante/mês", "Planos à venda hoje (lidos do código). Custo usa o custo por crédito ponderado do cenário e o % de uso dos créditos.", 12)
        cabecalho(
            ws,
            linha,
            ["Plano", "Preço por cobrança", "Meses por cobrança", "Créditos por cobrança", "Assinantes", "Receita/mês", "Créditos/mês", "Receita por crédito", "Custo dos créditos usados/mês", "Stripe/mês", "Margem de contribuição/mês", "Margem %"],
        )
        linha += 1
        self.linhas_planos = []
        taxa = f"({P['stripe_pct']}+{P['stripe_billing_pct']}+{C['pct_clientes_internacionais']}*({P['stripe_intl_pct']}+{P['stripe_conversao_pct']}))"
        for p in self.prem["planos"]:
            r = linha
            ws.cell(row=r, column=1, value=p["nome"]).font = _font()
            for col, val, fmt in ((2, p["preco_por_cobranca"], F_USD), (3, p["meses_por_cobranca"], F_NUM), (4, p["creditos_por_cobranca"], F_NUM)):
                cel = ws.cell(row=r, column=col, value=val)
                cel.font = _font(color=AZUL_INPUT)
                cel.number_format = fmt
            ws.cell(row=r, column=2).comment = Comment(f"Fonte: {p['fonte']}", "cost-analyst")
            cel = ws.cell(row=r, column=5, value=f"={C['assinantes_' + p['id']]}")
            cel.font = _font(color=VERDE_LINK)
            formulas = {
                6: (f"=B{r}/C{r}", F_USD),
                7: (f"=D{r}/C{r}", F_NUM),
                8: (f"=IF(G{r}>0,F{r}/G{r},0)", F_USD4),
                9: (f"=G{r}*{C['utilizacao_creditos']}*{self.celulas['custo_por_credito_ponderado']}", F_USD),
                10: (f"=(B{r}*{taxa}+{P['stripe_fixo']})/C{r}", F_USD),
                11: (f"=F{r}-I{r}-J{r}", F_USD),
                12: (f"=IF(F{r}>0,K{r}/F{r},0)", F_PCT),
            }
            for col, (f, fmt) in formulas.items():
                cel = ws.cell(row=r, column=col, value=f)
                cel.number_format = fmt
                cel.font = _font(color=VERDE_LINK if col == 5 else "000000")
            self.celulas[f"plano_{p['id']}_contribuicao"] = ref("Planos", f"K{r}")
            self.celulas[f"plano_{p['id']}_margem"] = ref("Planos", f"L{r}")
            self.linhas_planos.append(r)
            linha += 1
        self.planos_ini, self.planos_fim = self.linhas_planos[0], self.linhas_planos[-1]
        larguras(ws, [18, 12, 10, 12, 11, 12, 11, 12, 15, 11, 15, 10])

        graf = BarChart()
        graf.type = "col"
        graf.title = "Margem de contribuição por assinante/mês (US$)"
        graf.y_axis.title = "US$"
        dados = Reference(ws, min_col=11, min_row=4, max_row=self.planos_fim)
        cats = Reference(ws, min_col=1, min_row=5, max_row=self.planos_fim)
        graf.add_data(dados, titles_from_data=True)
        graf.set_categories(cats)
        graf.height, graf.width = 7, 16
        ws.add_chart(graf, f"A{self.planos_fim + 3}")

    # -- aba Mensal
    def aba_mensal(self) -> None:
        ws = self.wb.create_sheet("Mensal")
        P, C, K = self.P, self.C, self.celulas
        linha = titulo(ws, "MENSAL — resultado do cenário (US$ e R$)", "Franquias grátis aplicadas aqui. Modal desconta US$ 30/mês do plano Starter.", 4)
        cabecalho(ws, linha, ["Linha", "US$", "R$", "Observação"])
        linha += 1
        pi, pf = self.planos_ini, self.planos_fim
        cambio = P["usd_brl"]

        def lin(nome: str, chave: str, formula: str, fmt: str = F_USD, obs: str = "", negrito: bool = False, brl: bool = True) -> None:
            nonlocal linha
            ws.cell(row=linha, column=1, value=nome).font = _font(bold=negrito)
            cel = ws.cell(row=linha, column=2, value=formula)
            cel.number_format = fmt
            cel.font = _font(bold=negrito)
            if brl:
                c2 = ws.cell(row=linha, column=3, value=f"=B{linha}*{cambio}")
                c2.number_format = F_BRL
                c2.font = _font(bold=negrito)
            ws.cell(row=linha, column=4, value=obs).font = _font(size=9, color="465469")
            if negrito:
                for col in range(1, 5):
                    ws.cell(row=linha, column=col).fill = PatternFill("solid", fgColor=COR_TOTAL)
            K[chave] = ref("Mensal", f"B{linha}")
            linha += 1

        secao(ws, linha, "Volume", 4)
        linha += 1
        lin("Assinantes", "assinantes", f"=SUM(Planos!$E${pi}:$E${pf})", F_NUM, brl=False)
        lin("Créditos vendidos no mês", "creditos_vendidos", f"=SUMPRODUCT(Planos!$E${pi}:$E${pf},Planos!$G${pi}:$G${pf})", F_NUM, brl=False)
        lin(
            "Créditos usados no mês",
            "creditos_usados",
            f"={K['creditos_vendidos']}*{C['utilizacao_creditos']}+{C['cadastros_gratis_mes']}*{P['creditos_cadastro']}*{C['utilizacao_creditos_cadastro']}",
            F_NUM,
            "pagos × uso + créditos de cadastro",
            brl=False,
        )
        lin("Jobs automáticos", "jobs_auto", f"={K['creditos_usados']}*{C['pct_creditos_auto']}/{K['auto_creditos']}", F_NUM2, brl=False)
        lin("Jobs manuais", "jobs_manual", f"={K['creditos_usados']}*(1-{C['pct_creditos_auto']})/{K['manual_creditos']}", F_NUM2, brl=False)
        lin("Usuários retidos (MRU, aprox.)", "mru", f"={K['assinantes']}+{C['cadastros_gratis_mes']}", F_NUM, brl=False)
        lin(
            "Egress total do S3 (GB)",
            "egress_gb",
            f"=({K['jobs_auto']}*({K['auto_mb_origem']}*{C['s3_para_modal_cobra_egress']}+{K['auto_mb_clipes']}*{P['downloads_por_clipe']})"
            f"+{K['jobs_manual']}*({K['manual_mb_origem']}*{C['s3_para_modal_cobra_egress']}+{K['manual_mb_clipes']}*{P['downloads_por_clipe']}))/1024",
            F_NUM2,
            brl=False,
        )
        lin("Execuções Inngest", "execucoes", f"=({K['jobs_auto']}+{K['jobs_manual']})*{P['inngest_exec_por_job']}", F_NUM, brl=False)

        def soma(k: str) -> str:
            return f"{K['jobs_auto']}*{K['auto_' + k]}+{K['jobs_manual']}*{K['manual_' + k]}"

        secao(ws, linha, "Receita", 4)
        linha += 1
        lin("Receita bruta (MRR)", "receita", f"=SUMPRODUCT(Planos!$E${pi}:$E${pf},Planos!$F${pi}:$F${pf})", negrito=True, obs="anuais divididos por 12")

        secao(ws, linha, "Custos variáveis", 4)
        linha += 1
        self.var_ini = linha
        lin("Modal (GPU)", "v_modal", f"=MAX(0,{soma('modal')}-{P['modal_credito_mensal']})", obs="desconta crédito grátis do Modal")
        lin("Gemini", "v_gemini", f"={soma('gemini')}")
        lin("Proxy Decodo", "v_proxy", f"={soma('proxy')}")
        lin("S3 egress", "v_s3_egress", f"=MAX(0,{K['egress_gb']}-{P['s3_egress_gratis_gb']})*{P['s3_egress_gb']}", obs="100 GB/mês grátis")
        lin("S3 armazenamento", "v_s3_storage", f"={soma('s3_storage_mes')}", obs="clipes acumulados")
        lin("S3 requisições", "v_s3_req", f"={soma('s3_requests')}")
        lin("Vercel funções", "v_vercel", f"=MAX(0,{soma('vercel')}-{P['vercel_credito_uso']})", obs="desconta os US$ 20 de uso do Pro")
        self.var_fim = linha - 1
        lin("Total variável", "total_variavel", f"=SUM(B{self.var_ini}:B{self.var_fim})", negrito=True)

        secao(ws, linha, "Taxas de pagamento", 4)
        linha += 1
        lin("Stripe", "stripe", f"=SUMPRODUCT(Planos!$E${pi}:$E${pf},Planos!$J${pi}:$J${pf})", obs="2,9% + 0,30 + Billing 0,7% + internacionais")

        secao(ws, linha, "Custos fixos", 4)
        linha += 1
        self.fix_ini = linha
        lin("Vercel Pro", "f_vercel", f"={P['vercel_pro_mes']}")
        lin("Neon Postgres", "f_neon", f"={P['neon_cu_horas_mes']}*{P['neon_cu_hora']}+{P['neon_storage_gb']}*{P['neon_storage_gb_mes']}")
        lin("Clerk", "f_clerk", f"=IF({K['mru']}>{P['clerk_mru_gratis']},{P['clerk_pro_mes']}+({K['mru']}-{P['clerk_mru_gratis']})*{P['clerk_mru_excedente']},0)", obs="grátis até a franquia de MRU")
        lin("Inngest", "f_inngest", f"=IF({K['execucoes']}>{P['inngest_exec_gratis']},{P['inngest_pro_mes']},0)", obs="grátis até 50 mil execuções")
        lin("Upstash Redis", "f_upstash", f"=MAX(0,{K['mru']}*{P['upstash_cmd_por_usuario']}-{P['upstash_cmd_gratis']})/100000*{P['upstash_100k_cmd']}")
        lin("Domínio", "f_dominio", f"={P['dominio_ano']}/12")
        self.fix_fim = linha - 1
        lin("Total fixo", "total_fixo", f"=SUM(B{self.fix_ini}:B{self.fix_fim})", negrito=True)

        secao(ws, linha, "Resultado", 4)
        linha += 1
        lin("Custo total", "custo_total", f"={K['total_variavel']}+{K['stripe']}+{K['total_fixo']}", negrito=True)
        lin("Resultado (receita − custos)", "resultado", f"={K['receita']}-{K['custo_total']}", negrito=True)
        lin("Margem", "margem_pct", f"=IF({K['receita']}>0,{K['resultado']}/{K['receita']},0)", F_PCT, brl=False)
        lin(
            "Margem de contribuição média por assinante",
            "contrib_media",
            f"=IF({K['assinantes']}>0,SUMPRODUCT(Planos!$E${pi}:$E${pf},Planos!$K${pi}:$K${pf})/{K['assinantes']},0)",
        )
        lin(
            "Ponto de equilíbrio (assinantes)",
            "break_even",
            f'=IF({K["contrib_media"]}>0,{K["total_fixo"]}/{K["contrib_media"]},"sem margem")',
            F_NUM2,
            "fixos ÷ contribuição média, no mix atual",
            brl=False,
        )
        larguras(ws, [44, 14, 16, 42])

        graf = BarChart()
        graf.type = "bar"
        graf.title = "Custos do mês por serviço (US$)"
        graf.add_data(Reference(ws, min_col=2, min_row=self.var_ini, max_row=self.var_fim), titles_from_data=False)
        graf.set_categories(Reference(ws, min_col=1, min_row=self.var_ini, max_row=self.var_fim))
        graf.legend = None
        graf.height, graf.width = 7, 14
        ws.add_chart(graf, "F4")
        graf2 = BarChart()
        graf2.type = "bar"
        graf2.title = "Custos fixos do mês (US$)"
        graf2.add_data(Reference(ws, min_col=2, min_row=self.fix_ini, max_row=self.fix_fim), titles_from_data=False)
        graf2.set_categories(Reference(ws, min_col=1, min_row=self.fix_ini, max_row=self.fix_fim))
        graf2.legend = None
        graf2.height, graf2.width = 7, 14
        ws.add_chart(graf2, "F20")

    # -- aba Comparativo
    def aba_comparativo(self) -> None:
        ws = self.wb.create_sheet("Comparativo")
        linha = titulo(ws, "COMPARATIVO — custo por crédito (job automático) por duração e modo de download", "Compare com a receita por crédito dos planos (linha de baixo). Acima dela, o plano dá prejuízo no uso.", 5)
        cabecalho(ws, linha, ["Duração do vídeo (min)"] + MODOS)
        cab = linha
        linha += 1
        ini = linha
        for d in DURACOES_COMPARATIVO:
            cel = ws.cell(row=linha, column=1, value=d)
            cel.font = _font(color=AZUL_INPUT, bold=True)
            for j, modo in enumerate(MODOS, start=2):
                col_cab = f"{get_column_letter(j)}${cab}"
                f = self.f_auto(f"$A{linha}", col_cab)
                cel = ws.cell(row=linha, column=j, value=f"=({f['modal']}+{f['gemini']}+{f['proxy']}+{f['s3_origem']}+{f['s3_egress_clipes']}+{f['s3_storage_mes']}+{f['s3_requests']}+{f['vercel']})/{f['creditos']}")
                cel.number_format = F_USD4
                cel.font = _font()
                self.celulas[f"comp_{d}_{modo}"] = ref("Comparativo", f"{get_column_letter(j)}{linha}")
            linha += 1
        fim = linha - 1
        linha += 1
        secao(ws, linha, "Receita por crédito dos planos", 5)
        linha += 1
        for r in self.linhas_planos:
            ws.cell(row=linha, column=1, value=f"=Planos!A{r}").font = _font(color=VERDE_LINK)
            cel = ws.cell(row=linha, column=2, value=f"=Planos!H{r}")
            cel.number_format = F_USD4
            cel.font = _font(color=VERDE_LINK)
            linha += 1
        larguras(ws, [24, 16, 16, 16, 16])
        graf = BarChart()
        graf.type = "col"
        graf.title = "Custo por crédito por modo de download (US$)"
        graf.y_axis.title = "US$ por crédito"
        graf.x_axis.title = "Duração do vídeo (min)"
        graf.add_data(Reference(ws, min_col=2, max_col=1 + len(MODOS), min_row=cab, max_row=fim), titles_from_data=True)
        graf.set_categories(Reference(ws, min_col=1, min_row=ini, max_row=fim))
        graf.height, graf.width = 8, 18
        ws.add_chart(graf, "G4")

    # -- aba Painel
    def aba_painel(self) -> None:
        ws = self.wb.create_sheet("Painel", 0)
        K, P = self.celulas, self.P
        titulo(ws, "PAINEL — custo para manter o AI Podcast Clipper no ar", f"Gerado de premissas.yaml ({self.prem['meta']['atualizado_em']}). Edite o cenário na aba Cenário.", 6)
        cards = [
            ("RECEITA (MRR)", K["receita"]),
            ("CUSTO TOTAL", K["custo_total"]),
            ("RESULTADO", K["resultado"]),
        ]
        for i, (rot, r) in enumerate(cards):
            col = 1 + i * 2
            c = ws.cell(row=4, column=col, value=rot)
            c.font = _font(bold=True, size=9, color="334154")
            v = ws.cell(row=5, column=col, value=f"={r}")
            v.font = _font(bold=True, size=16, color=COR_CABECALHO)
            v.number_format = F_USD
            b = ws.cell(row=6, column=col, value=f"={r}*{P['usd_brl']}")
            b.font = _font(size=11, color="465469")
            b.number_format = F_BRL
            for rr in (4, 5, 6):
                for cc in (col, col + 1):
                    ws.cell(row=rr, column=cc).fill = PatternFill("solid", fgColor="EDF1FF")
            ws.merge_cells(start_row=4, start_column=col, end_row=4, end_column=col + 1)
            ws.merge_cells(start_row=5, start_column=col, end_row=5, end_column=col + 1)
            ws.merge_cells(start_row=6, start_column=col, end_row=6, end_column=col + 1)
        kpis = [
            ("Margem do mês", K["margem_pct"], F_PCT),
            ("Assinantes", K["assinantes"], F_NUM),
            ("Ponto de equilíbrio (assinantes)", K["break_even"], F_NUM2),
            ("Custo por crédito (auto)", K["auto_por_credito"], F_USD4),
            ("Custo por crédito (manual)", K["manual_por_credito"], F_USD4),
            ("Custo por crédito ponderado", K["custo_por_credito_ponderado"], F_USD4),
        ]
        linha = 8
        cabecalho(ws, linha, ["Indicador", "Valor", "", "Categoria", "US$/mês", "% do custo"])
        linha += 1
        for rot, r, fmt in kpis:
            ws.cell(row=linha, column=1, value=rot).font = _font()
            c = ws.cell(row=linha, column=2, value=f"={r}")
            c.number_format = fmt
            c.font = _font(bold=True)
            linha += 1
        categorias = [
            ("GPU (Modal)", f"={K['v_modal']}"),
            ("Proxy do YouTube (Decodo)", f"={K['v_proxy']}"),
            ("IA (Gemini)", f"={K['v_gemini']}"),
            ("Storage e CDN (S3)", f"={K['v_s3_egress']}+{K['v_s3_storage']}+{K['v_s3_req']}"),
            ("Pagamentos (Stripe)", f"={K['stripe']}"),
            ("Hospedagem (Vercel + domínio)", f"={K['f_vercel']}+{K['v_vercel']}+{K['f_dominio']}"),
            ("Banco de dados (Neon)", f"={K['f_neon']}"),
            ("Auth, filas e rate limit (Clerk, Inngest, Upstash)", f"={K['f_clerk']}+{K['f_inngest']}+{K['f_upstash']}"),
        ]
        lc = 9
        for rot, f in categorias:
            ws.cell(row=lc, column=4, value=rot).font = _font()
            c = ws.cell(row=lc, column=5, value=f)
            c.number_format = F_USD
            c.font = _font()
            p = ws.cell(row=lc, column=6, value=f"=IF({K['custo_total']}>0,E{lc}/{K['custo_total']},0)")
            p.number_format = F_PCT
            p.font = _font()
            lc += 1
        ws.cell(row=lc, column=4, value="Total").font = _font(bold=True)
        t = ws.cell(row=lc, column=5, value=f"=SUM(E9:E{lc - 1})")
        t.number_format = F_USD
        t.font = _font(bold=True)
        self.celulas["painel_total"] = ref("Painel", f"E{lc}")
        larguras(ws, [32, 16, 4, 46, 14, 12])
        graf = BarChart()
        graf.type = "bar"
        graf.title = "Para onde vai o dinheiro (US$/mês)"
        graf.add_data(Reference(ws, min_col=5, min_row=9, max_row=lc - 1), titles_from_data=False)
        graf.set_categories(Reference(ws, min_col=4, min_row=9, max_row=lc - 1))
        graf.legend = None
        graf.height, graf.width = 8, 18
        ws.add_chart(graf, f"A{lc + 3}")

    def aba_leiame(self) -> None:
        ws = self.wb.create_sheet("Leia-me")
        titulo(ws, "COMO USAR ESTE SIMULADOR", None, 2)
        textos = [
            "1. Aba Cenário: mude assinantes, uso dos créditos, duração média dos vídeos e o modo de download. Tudo recalcula.",
            "2. Aba Premissas: preços oficiais (com fonte e data) e consumo por job. Células amarelas são estimativas: troque por medições reais.",
            "3. Aba Custo por Job: quanto custa um job automático e um manual, item a item.",
            "4. Aba Planos: margem de contribuição por assinante em cada plano.",
            "5. Aba Mensal: resultado do mês com as franquias grátis aplicadas.",
            "6. Aba Comparativo: custo por crédito por duração e modo de download, contra a receita por crédito dos planos.",
            "Cores: azul = valor digitado; preto = fórmula; verde = vem de outra aba; fundo amarelo = estimativa ou alavanca do cenário.",
            "Este arquivo é gerado por scripts/custos/gerar_simulador.py a partir de docs/operacao/custos/premissas.yaml. Edições à mão aqui são sobrescritas na próxima geração: para mudar premissas de forma permanente, edite o YAML ou chame o agente cost-analyst.",
            "Modos de download: completo = vídeo inteiro pelo proxy (fluxo atual); audio_trechos = só o áudio, depois só os trechos dos clipes (melhoria planejada); upload = arquivo enviado pelo usuário, sem proxy.",
        ]
        for i, t in enumerate(textos, start=3):
            c = ws.cell(row=i, column=1, value=t)
            c.font = _font()
            c.alignment = Alignment(wrap_text=True, vertical="top")
            ws.merge_cells(start_row=i, start_column=1, end_row=i, end_column=2)
            ws.row_dimensions[i].height = 32
        larguras(ws, [70, 50])

    def construir(self) -> Workbook:
        self.wb.remove(self.wb.active)
        self.aba_premissas()
        self.aba_cenario()
        self.aba_job()
        self.aba_planos()
        self.aba_mensal()
        self.aba_comparativo()
        self.aba_painel()
        self.aba_leiame()
        ordem = ["Painel", "Cenário", "Mensal", "Planos", "Custo por Job", "Comparativo", "Premissas", "Leia-me"]
        self.wb._sheets = [self.wb[n] for n in ordem]
        self.wb.active = 0
        self.wb.calculation.fullCalcOnLoad = True
        return self.wb


def construir_planilha(prem: dict) -> tuple[Workbook, dict[str, str]]:
    c = Construtor(prem)
    wb = c.construir()
    return wb, c.celulas


# ---------------------------------------------------------------- relatório
def _usd(x: float) -> str:
    return f"US$ {x:,.2f}".replace(",", "X").replace(".", ",").replace("X", ".")


def _usd4(x: float) -> str:
    return f"US$ {x:,.4f}".replace(",", "X").replace(".", ",").replace("X", ".")


def _brl(x: float) -> str:
    return f"R$ {x:,.2f}".replace(",", "X").replace(".", ",").replace("X", ".")


def _num(x: float, casas: int = 0) -> str:
    return f"{x:,.{casas}f}".replace(",", "X").replace(".", ",").replace("X", ".")


def _pct(x: float) -> str:
    return f"{x * 100:.1f}%".replace(".", ",")


def gerar_relatorio(prem: dict) -> str:
    m = Modelo(prem)
    c = prem["cenario"]
    mes = m.mensal()
    planos = m.planos()
    auto = m.job_auto(c["duracao_media_video_min"], c["modo_download"])
    manual = m.job_manual(c["cortes_por_job_manual"], c["duracao_corte_manual_s"], c["duracao_media_video_min"], c["modo_download"])
    cambio = mes["usd_brl"]
    L: list[str] = []
    L.append("# Relatório de custos operacionais")
    L.append("")
    L.append(f"> Gerado por `scripts/custos/gerar_simulador.py` a partir de `premissas.yaml` (premissas de {prem['meta']['atualizado_em']}). Não edite à mão: rode o gerador ou chame o agente `cost-analyst`.")
    L.append("")
    L.append("## Cenário")
    L.append("")
    ass = ", ".join(f"{p['nome']}: {p['assinantes']}" for p in planos)
    L.append(f"- Assinantes: {ass} (total {mes['assinantes']})")
    L.append(f"- Cadastros grátis no mês: {c['cadastros_gratis_mes']}; uso dos créditos pagos {_pct(c['utilizacao_creditos'])}, dos de cadastro {_pct(c['utilizacao_creditos_cadastro'])}")
    L.append(f"- Vídeo médio de {c['duracao_media_video_min']} min; {_pct(c['pct_creditos_auto'])} dos créditos no modo automático; pedidos manuais de {c['cortes_por_job_manual']} cortes de {c['duracao_corte_manual_s']} s")
    L.append(f"- Modo de download: `{c['modo_download']}`; {_pct(c['pct_downloads_com_proxy'])} pelo proxy; {_pct(c['pct_clientes_internacionais'])} de cartões internacionais")
    L.append("")
    L.append("## Resultado do mês")
    L.append("")
    L.append("| Linha | US$ | R$ |")
    L.append("|---|---:|---:|")
    L.append(f"| **Receita (MRR)** | {_usd(mes['receita'])} | {_brl(mes['receita'] * cambio)} |")
    for k, val in mes["variaveis"].items():
        L.append(f"| {k} | {_usd(val)} | {_brl(val * cambio)} |")
    L.append(f"| Stripe | {_usd(mes['stripe'])} | {_brl(mes['stripe'] * cambio)} |")
    for k, val in mes["fixos"].items():
        L.append(f"| {k} | {_usd(val)} | {_brl(val * cambio)} |")
    L.append(f"| **Custo total** | {_usd(mes['custo_total'])} | {_brl(mes['custo_total'] * cambio)} |")
    L.append(f"| **Resultado** | {_usd(mes['resultado'])} | {_brl(mes['resultado'] * cambio)} |")
    L.append("")
    be = mes["break_even"]
    L.append(f"- Margem do mês: **{_pct(mes['margem_pct'])}**")
    L.append(f"- Ponto de equilíbrio: **{_num(be, 1)} assinantes** no mix atual (contribuição média de {_usd(mes['contrib_media'])} por assinante)" if be is not None else "- Ponto de equilíbrio: não há, a contribuição média por assinante é negativa")
    L.append(f"- Créditos usados: {_num(mes['creditos_usados'])}; jobs automáticos {_num(mes['jobs_auto'], 1)}, manuais {_num(mes['jobs_manual'], 1)}; egress do S3 {_num(mes['egress_gb'], 1)} GB")
    L.append("")
    L.append("## Custo por job (bruto, sem franquias)")
    L.append("")
    L.append("| Item | Automático | Manual |")
    L.append("|---|---:|---:|")
    for k, rot in (("creditos", "Créditos cobrados"), ("gpu_s", "Segundos de GPU"), ("mb_download", "MB pelo proxy")):
        L.append(f"| {rot} | {_num(auto[k])} | {_num(manual[k])} |")
    for k, rot in (("modal", "Modal"), ("gemini", "Gemini"), ("proxy", "Proxy Decodo"), ("s3_origem", "S3 origem → Modal"), ("s3_egress_clipes", "S3 entrega de clipes"), ("s3_storage_mes", "S3 armazenamento"), ("s3_requests", "S3 requisições"), ("vercel", "Vercel (função esperando)"), ("total", "**Total**"), ("por_credito", "**Por crédito**")):
        L.append(f"| {rot} | {_usd4(auto[k])} | {_usd4(manual[k])} |")
    L.append("")
    L.append("## Margem por plano (por assinante/mês)")
    L.append("")
    L.append("| Plano | Receita/mês | Receita por crédito | Custo dos créditos usados | Stripe | Contribuição | Margem |")
    L.append("|---|---:|---:|---:|---:|---:|---:|")
    for p in planos:
        L.append(f"| {p['nome']} | {_usd(p['receita_mes'])} | {_usd4(p['receita_por_credito'])} | {_usd(p['custo_creditos_mes'])} | {_usd(p['stripe_mes'])} | {_usd(p['contribuicao_mes'])} | {_pct(p['margem_pct'])} |")
    L.append("")
    L.append("## Custo por crédito por modo de download (job automático)")
    L.append("")
    L.append("| Duração | " + " | ".join(MODOS) + " |")
    L.append("|---:|" + "---:|" * len(MODOS))
    for d in DURACOES_COMPARATIVO:
        L.append(f"| {d} min | " + " | ".join(_usd4(m.job_auto(d, modo)["por_credito"]) for modo in MODOS) + " |")
    menor = min(p["receita_por_credito"] for p in planos)
    L.append("")
    L.append(f"Menor receita por crédito entre os planos: **{_usd4(menor)}** (planos anuais). Custo por crédito acima disso dá prejuízo no uso.")
    L.append("")
    L.append("## Premissas estimadas (trocar por medição)")
    L.append("")
    for k, it in prem["consumo"].items():
        if it["status"] == "estimado":
            L.append(f"- `{k}` = {it['valor']}: {it['descricao']}. Medir: {it['como_medir']}")
    L.append("")
    L.append("## Fontes dos preços")
    L.append("")
    vistos = set()
    for k, it in prem["precos"].items():
        url = it.get("url") or ""
        if url and url not in vistos:
            vistos.add(url)
            L.append(f"- [{it['fonte']}]({url}) ({it['data']})")
    L.append("")
    return "\n".join(L)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--premissas", type=Path, default=PREMISSAS_PADRAO)
    ap.add_argument("--saida", type=Path, default=SAIDA_PADRAO)
    args = ap.parse_args()
    prem = carregar_premissas(args.premissas)
    wb, _ = construir_planilha(prem)
    args.saida.mkdir(parents=True, exist_ok=True)
    xlsx = args.saida / "simulador-custos.xlsx"
    wb.save(xlsx)
    md = args.saida / "relatorio-custos.md"
    md.write_text(gerar_relatorio(prem), encoding="utf-8")
    print(f"Gerado: {xlsx}")
    print(f"Gerado: {md}")


if __name__ == "__main__":
    main()
