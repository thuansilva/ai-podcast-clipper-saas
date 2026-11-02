import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { PricingComparisonTable } from "~/components/landing/pricing-comparison-table";

describe("PricingComparisonTable - rolagem horizontal (WCAG 2.1.1 Keyboard)", () => {
  it("o contêiner que rola em telas estreitas é focável por teclado", () => {
    render(<PricingComparisonTable />);
    const table = screen.getByRole("table", { name: "Comparação de funcionalidades por plano" });
    const scroller = table.parentElement!;

    expect(scroller).toHaveAttribute("tabindex", "0");
  });

  it("o contêiner que rola é uma região com nome acessível", () => {
    render(<PricingComparisonTable />);
    const region = screen.getByRole("region", { name: "Comparação de funcionalidades por plano" });

    expect(region).toContainElement(screen.getByRole("table"));
  });
});
