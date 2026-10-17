"""Testes do simulador de custos.

Rodar (de dentro de scripts/custos/, com as dependências de requirements.txt):
    python -m pytest -q

O teste principal gera a planilha, avalia TODAS as fórmulas com a biblioteca
`formulas` (sem Excel/LibreOffice) e compara as células-chave com o modelo em
Python (`Modelo`). Se as duas implementações divergirem, uma delas está errada.
"""

from __future__ import annotations

import copy
import math
from pathlib import Path

import formulas
import pytest

from gerar_simulador import (
    DURACOES_COMPARATIVO,
    MODOS,
    PREMISSAS_PADRAO,
    Modelo,
    carregar_premissas,
    construir_planilha,
    gerar_relatorio,
)


@pytest.fixture(scope="module")
def prem() -> dict:
    return carregar_premissas(PREMISSAS_PADRAO)


def _avaliar(prem: dict, tmp_path: Path) -> tuple[dict, dict]:
    wb, celulas = construir_planilha(prem)
    arq = tmp_path / "sim.xlsx"
    wb.save(arq)
    xl = formulas.ExcelModel().loads(str(arq)).finish()
    sol = xl.calculate()
    valores = {}
    for chave, val in sol.items():
        # chave: "'[sim.xlsx]PAINEL'!B5" (aba em maiúsculas)
        if "]" not in chave or "!" not in chave:
            continue
        aba = chave.split("]")[1].split("'!")[0].upper()
        cel = chave.split("!")[1].upper()
        v = val.value[0, 0] if hasattr(val, "value") else val
        valores[(aba, cel)] = v
    return valores, celulas


def _valor(valores: dict, referencia: str):
    aba, cel = referencia.split("!")
    return valores[(aba.strip("'").upper(), cel.replace("$", "").upper())]


def _perto(a, b) -> bool:
    return math.isclose(float(a), float(b), rel_tol=1e-9, abs_tol=1e-9)


def test_premissas_tem_fonte_e_status(prem):
    for k, it in prem["precos"].items():
        assert it.get("fonte"), f"{k} sem fonte"
        assert it.get("data"), f"{k} sem data"
        assert "url" in it, f"{k} sem campo url"
    for k, it in prem["consumo"].items():
        assert it["status"] in {"codigo", "medido", "estimado"}, k
        assert it.get("como_medir"), f"{k} sem como_medir"
    assert prem["cenario"]["modo_download"] in MODOS


def test_valor_calculado_a_mao(prem):
    m = Modelo(prem)
    v = m.v
    job = m.job_auto(60, "completo")
    # 60 min * 20 MB/min = 1200 MB -> 1200/1024 GB * US$ 4/GB * 100% pelo proxy
    assert _perto(job["proxy"], 1200 / 1024 * 4.0 * prem["cenario"]["pct_downloads_com_proxy"])
    assert job["creditos"] == 60
    gpu = v["gpu_carga_modelos_s"] + v["gpu_transcricao_s_por_min"] * 60 + v["gpu_espera_gemini_s"] + 5 * v["gpu_por_clipe_s"] + v["gpu_ocioso_s"]
    assert _perto(job["gpu_s"], gpu)
    assert m.job_auto(60, "upload")["proxy"] == 0


def test_formulas_batem_com_modelo_python(prem, tmp_path):
    valores, celulas = _avaliar(prem, tmp_path)
    m = Modelo(prem)
    c = prem["cenario"]
    mes = m.mensal()
    auto = m.job_auto(c["duracao_media_video_min"], c["modo_download"])
    manual = m.job_manual(c["cortes_por_job_manual"], c["duracao_corte_manual_s"], c["duracao_media_video_min"], c["modo_download"])

    esperado = {
        "receita": mes["receita"],
        "total_variavel": mes["total_variavel"],
        "stripe": mes["stripe"],
        "total_fixo": mes["total_fixo"],
        "custo_total": mes["custo_total"],
        "resultado": mes["resultado"],
        "margem_pct": mes["margem_pct"],
        "egress_gb": mes["egress_gb"],
        "v_modal": mes["variaveis"]["Modal (GPU)"],
        "v_proxy": mes["variaveis"]["Proxy Decodo"],
        "v_gemini": mes["variaveis"]["Gemini"],
        "v_s3_egress": mes["variaveis"]["S3 egress"],
        "v_vercel": mes["variaveis"]["Vercel funções"],
        "f_neon": mes["fixos"]["Neon Postgres"],
        "auto_por_credito": auto["por_credito"],
        "manual_por_credito": manual["por_credito"],
        "auto_total": auto["total"],
        "manual_total": manual["total"],
        "painel_total": mes["custo_total"],
    }
    for p in m.planos():
        esperado[f"plano_{p['id']}_contribuicao"] = p["contribuicao_mes"]
    for d in DURACOES_COMPARATIVO:
        for modo in MODOS:
            esperado[f"comp_{d}_{modo}"] = m.job_auto(d, modo)["por_credito"]

    for nome, val in esperado.items():
        obtido = _valor(valores, celulas[nome])
        assert _perto(obtido, val), f"{nome}: planilha={obtido} python={val}"


def test_sem_erros_de_formula(prem, tmp_path):
    valores, _ = _avaliar(prem, tmp_path)
    erros = {k: v for k, v in valores.items() if isinstance(v, str) and v.startswith("#")}
    assert not erros, erros


@pytest.mark.parametrize("modo", MODOS)
def test_cada_modo_de_download_bate(prem, tmp_path, modo):
    alt = copy.deepcopy(prem)
    alt["cenario"]["modo_download"] = modo
    valores, celulas = _avaliar(alt, tmp_path)
    mes = Modelo(alt).mensal()
    assert _perto(_valor(valores, celulas["resultado"]), mes["resultado"])
    if modo == "upload":
        assert _perto(_valor(valores, celulas["v_proxy"]), 0)


def test_relatorio_tem_secoes(prem):
    md = gerar_relatorio(prem)
    for secao in ("## Resultado do mês", "## Margem por plano", "## Custo por crédito por modo", "## Premissas estimadas", "## Fontes dos preços"):
        assert secao in md
