import { describe, it, expect, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import HomePage from "~/app/page";
import { auth } from "@clerk/nextjs/server";
import {
  PLAN_CONFIG,
  annualMonthlyEquivalentCents,
  formatUsd,
} from "~/config/plans";

vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn().mockResolvedValue({ userId: null }),
}));

async function renderHome(userId: string | null) {
  vi.mocked(auth).mockResolvedValue({ userId } as never);
  render(await HomePage());
}

describe("Home (landing) - estrutura e conteúdo", () => {
  it("tem um único h1 e as seções principais na ordem esperada", async () => {
    await renderHome(null);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);

    const h2s = screen
      .getAllByRole("heading", { level: 2 })
      .map((h) => h.textContent ?? "");
    const order = [
      /como funciona/i,
      /funcionalidades/i,
      /planos e preços/i,
      /edição manual/i,
      /perguntas frequentes/i,
    ];
    let cursor = -1;
    for (const re of order) {
      const idx = h2s.findIndex((t, i) => i > cursor && re.test(t));
      expect(idx, `seção ${re} fora de ordem/ausente`).toBeGreaterThan(cursor);
      cursor = idx;
    }
  });

  it("não pula níveis de heading (h1 → h2 → h3)", async () => {
    await renderHome(null);
    const levels = screen
      .getAllByRole("heading")
      .map((h) => Number(h.tagName.slice(1)));
    expect(levels[0]).toBe(1);
    for (let i = 1; i < levels.length; i++) {
      expect(levels[i]! - levels[i - 1]!).toBeLessThanOrEqual(1);
    }
  });

  it("anuncia as funcionalidades reais: 3 destaques (h3) + lista \"Também incluso\"", async () => {
    await renderHome(null);
    const features = document.getElementById("funcionalidades")!;
    const titles = within(features)
      .getAllByRole("heading", { level: 3 })
      .map((h) => h.textContent);
    expect(titles).toEqual([
      "Cortes com IA",
      "Enquadramento em quem fala",
      "Legendas com 10 estilos",
      "Também incluso",
    ]);
    for (const t of [
      /youtube ou upload/i,
      /cortes manuais/i,
      /adicione cortes/i,
      /gênero/i,
      /português/i,
      /editor/i,
      /créditos/i,
      /privacidade/i,
    ]) {
      expect(features, `item ausente: ${t}`).toHaveTextContent(t);
    }
  });

  it("Como funciona tem 3 passos numerados em lista ordenada", async () => {
    await renderHome(null);
    const section = document.getElementById("como-funciona")!;
    const ol = section.querySelector("ol")!;
    expect(within(ol).getAllByRole("listitem")).toHaveLength(3);
    expect(within(section).getAllByRole("heading", { level: 3 })).toHaveLength(3);
  });

  it("FAQ cobre os detalhes enxugados da seção de funcionalidades (cortes manuais, gênero)", async () => {
    await renderHome(null);
    expect(
      screen.getAllByRole("button", { name: /cortes manuais e o gênero/i }).length,
    ).toBeGreaterThan(0);
  });

  it("não promete o enquadramento absoluto: explica o que acontece quando ninguém fala em quadro", async () => {
    await renderHome(null);
    const features = document.getElementById("funcionalidades")!;
    expect(features).toHaveTextContent(/nenhum rosto está falando|ninguém está falando/i);
  });

  it("não contém afirmações sem base (métricas, 4K, 60 FPS, enterprise, créditos eternos)", async () => {
    await renderHome(null);
    const text = document.body.textContent ?? "";
    for (const forbidden of [
      /\b4K\b/i,
      /60 ?FPS/i,
      /10x/i,
      /99%/,
      /3 minutes|3 minutos/i,
      /enterprise/i,
      /white-label/i,
      /nunca expiram|never expire/i,
      /fila prioritária/i,
      /viral score/i,
      /all systems operational/i,
    ]) {
      expect(text, `afirmação sem base: ${forbidden}`).not.toMatch(forbidden);
    }
  });

  it("mostra preços vindos de PLAN_CONFIG (mensal por padrão)", async () => {
    await renderHome(null);
    const pricing = document.getElementById("precos")!;
    expect(pricing).toHaveTextContent(formatUsd(PLAN_CONFIG.STARTER.monthlyPriceCents));
    expect(pricing).toHaveTextContent(formatUsd(PLAN_CONFIG.PRO.monthlyPriceCents));
    expect(pricing).toHaveTextContent(`${PLAN_CONFIG.STARTER.monthlyCredits} créditos`);
    expect(pricing).toHaveTextContent(`${PLAN_CONFIG.PRO.monthlyCredits} créditos`);
    expect(pricing).toHaveTextContent(/2 ?h/);
    expect(pricing).toHaveTextContent(/3 ?h/);
    expect(annualMonthlyEquivalentCents("STARTER")).toBeGreaterThan(0);
  });

  it("FAQ cobre idioma, upload, YouTube bloqueado, créditos e exclusão de dados", async () => {
    await renderHome(null);
    for (const q of [
      /em quais idiomas/i,
      /fontes de vídeo/i,
      /youtube.*(não consegue|bloque)|não consegue baixar/i,
      /como funcionam os créditos/i,
      /crédito.*(falh|erro)|falha.*crédito/i,
      /excluo (a )?minha conta|excluir (a )?minha conta/i,
    ]) {
      expect(
        screen.getAllByRole("button", { name: q }).length,
        `pergunta ausente: ${q}`,
      ).toBeGreaterThan(0);
    }
  });
});

describe("Home (landing) - CTAs", () => {
  it("visitante: CTAs de entrada vão para /signup e preços para /signup", async () => {
    await renderHome(null);
    const hero = screen.getByRole("link", { name: /ganhar 10 créditos grátis/i });
    expect(hero).toHaveAttribute("href", "/signup");
    const finalCta = screen.getByRole("link", { name: /criar conta grátis/i });
    expect(finalCta).toHaveAttribute("href", "/signup");
    const pricing = document.getElementById("precos")!;
    for (const link of within(pricing).getAllByRole("link", { name: /assinar/i })) {
      expect(link).toHaveAttribute("href", "/signup");
    }
    expect(screen.queryByRole("link", { name: /ir para o painel/i })).toBeNull();
  });

  it("usuário logado: CTAs vão para /dashboard e preços para /dashboard/billing", async () => {
    await renderHome("user_123");
    const links = screen.getAllByRole("link", { name: /ir para o painel/i });
    expect(links.length).toBeGreaterThanOrEqual(2);
    for (const l of links) expect(l).toHaveAttribute("href", "/dashboard");
    const pricing = document.getElementById("precos")!;
    for (const link of within(pricing).getAllByRole("link", { name: /assinar/i })) {
      expect(link).toHaveAttribute("href", "/dashboard/billing");
    }
    expect(document.querySelector('a[href="/signup"]')).toBeNull();
  });
});
