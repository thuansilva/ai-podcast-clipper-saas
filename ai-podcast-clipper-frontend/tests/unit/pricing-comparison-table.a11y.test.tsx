import { describe, it, expect } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { PricingComparisonTable } from "~/components/landing/pricing-comparison-table";
import { PLAN_CONFIG, annualCredits } from "~/config/plans";

describe("PricingComparisonTable - Accessibility (WCAG 2.1 AA)", () => {
  it("a tabela tem legenda acessível (WCAG 1.3.1 Info and Relationships)", () => {
    render(<PricingComparisonTable />);
    expect(
      screen.getByRole("table", { name: "Comparação de funcionalidades por plano" }),
    ).toBeInTheDocument();
  });

  it("os cabeçalhos de plano são columnheader (um por coluna, incluindo Funcionalidades)", () => {
    render(<PricingComparisonTable />);
    const headers = screen.getAllByRole("columnheader");
    expect(headers).toHaveLength(3);
    expect(headers[0]).toHaveTextContent("Funcionalidades");
    expect(headers[1]).toHaveTextContent("Starter");
    expect(headers[2]).toHaveTextContent("Pro");
  });

  it("não lista planos nem recursos que não existem (Enterprise, 4K, API)", () => {
    const { container } = render(<PricingComparisonTable />);
    expect(container.textContent).not.toMatch(/enterprise|4K|API|tradu|thumbnail/i);
  });

  it("os números vêm de PLAN_CONFIG", () => {
    render(<PricingComparisonTable />);
    const credits = screen.getByRole("rowheader", { name: "Créditos por mês" }).closest("tr")!;
    const cells = within(credits).getAllByRole("cell");
    expect(cells[0]).toHaveTextContent(String(PLAN_CONFIG.STARTER.monthlyCredits));
    expect(cells[1]).toHaveTextContent(String(PLAN_CONFIG.PRO.monthlyCredits));
    const annual = screen
      .getByRole("rowheader", { name: /plano anual/i })
      .closest("tr")!;
    expect(within(annual).getAllByRole("cell")[1]).toHaveTextContent(
      annualCredits("PRO").toLocaleString("pt-BR"),
    );
    const dur = screen.getByRole("rowheader", { name: "Duração máxima do vídeo" }).closest("tr")!;
    expect(within(dur).getAllByRole("cell")[0]).toHaveTextContent("2h");
    expect(within(dur).getAllByRole("cell")[1]).toHaveTextContent("3h");
  });

  it("células booleanas têm texto alternativo, não só ícone (WCAG 1.1.1)", () => {
    render(<PricingComparisonTable />);
    const row = screen.getByRole("rowheader", { name: "Cortes com IA" }).closest("tr")!;
    for (const cell of within(row).getAllByRole("cell")) {
      expect(cell).toHaveTextContent("Incluído");
    }
  });
});
