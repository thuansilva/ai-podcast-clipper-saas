import { describe, it, expect, vi } from "vitest";
import { render } from "@testing-library/react";
import HomePage, { metadata as homeMetadata } from "~/app/page";
import PricingPage, { metadata as pricingMetadata } from "~/app/pricing/page";

vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn().mockResolvedValue({ userId: null }),
}));

describe("Páginas da landing - título e marcação de base (WCAG 2.4.2 / 1.3.1)", () => {
  it("a home tem título próprio que descreve o produto", () => {
    expect(homeMetadata.title).toMatch(/clipes/i);
  });

  it("a página de preços tem título próprio, diferente da home", () => {
    expect(pricingMetadata.title).toMatch(/planos e preços/i);
    expect(pricingMetadata.title).not.toBe(homeMetadata.title);
  });

  it("a raiz de cada landing carrega a classe .landing (escopo do anel de foco)", async () => {
    const home = render(await HomePage());
    expect(home.container.querySelector(".landing")).not.toBeNull();
    home.unmount();

    const pricing = render(await PricingPage());
    expect(pricing.container.querySelector(".landing")).not.toBeNull();
  });
});
