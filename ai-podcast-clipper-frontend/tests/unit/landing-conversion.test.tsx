import { describe, it, expect } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ComparisonSection } from "~/components/landing/comparison-section";
import { PricingSection } from "~/components/landing/pricing-section";
import { FAQSection } from "~/components/landing/faq-section";
import { Footer } from "~/components/landing/footer";
import { HowItWorksSection } from "~/components/landing/how-it-works-section";
import { FeaturesSection, HIGHLIGHTS, ALSO_INCLUDED } from "~/components/landing/features-section";
import { FinalCtaSection } from "~/components/landing/final-cta-section";
import { FAQ_ITEMS } from "~/config/faq";
import {
  PLAN_CONFIG,
  annualCredits,
  annualMonthlyEquivalentCents,
  formatUsd,
} from "~/config/plans";

describe("Landing Conversion Components", () => {
  it("renders HowItWorksSection with 3 ordered, short steps", () => {
    render(<HowItWorksSection />);
    expect(screen.getByRole("heading", { level: 2, name: /como funciona/i })).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(document.querySelector("ol")).not.toBeNull();
    for (const p of document.querySelectorAll("li p")) {
      expect((p.textContent ?? "").split(/\s+/).length).toBeLessThanOrEqual(16);
    }
  });

  it("renders FeaturesSection with 3 highlights (h3) and a compact Também incluso list", () => {
    render(<FeaturesSection />);
    expect(HIGHLIGHTS).toHaveLength(3);
    const h3s = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
    expect(h3s).toEqual([...HIGHLIGHTS.map((h) => h.title), "Também incluso"]);
    const listItems = screen.getAllByRole("listitem");
    expect(listItems).toHaveLength(HIGHLIGHTS.length + ALSO_INCLUDED.length);
    for (const svg of document.querySelectorAll("svg")) {
      expect(svg).toHaveAttribute("aria-hidden", "true");
    }
  });

  it("renders ComparisonSection with manual vs clipper comparison", () => {
    render(<ComparisonSection />);
    expect(screen.getByRole("heading", { level: 2, name: /edição manual vs\. podcast clipper/i })).toBeInTheDocument();
    expect(screen.getAllByText(/Edição manual:/).length).toBeGreaterThan(0);
  });

  it("renders PricingSection with prices from PLAN_CONFIG (monthly, then annual)", () => {
    render(<PricingSection isAuthenticated={false} />);
    expect(screen.getByText(formatUsd(PLAN_CONFIG.STARTER.monthlyPriceCents))).toBeInTheDocument();
    expect(screen.getByText(formatUsd(PLAN_CONFIG.PRO.monthlyPriceCents))).toBeInTheDocument();

    fireEvent.click(screen.getByRole("switch", { name: /cobrança anual/i }));
    expect(screen.getByText(formatUsd(annualMonthlyEquivalentCents("STARTER")))).toBeInTheDocument();
    expect(screen.getByText(formatUsd(annualMonthlyEquivalentCents("PRO")))).toBeInTheDocument();
    expect(
      screen.getByText(new RegExp(`Cobrado ${formatUsd(PLAN_CONFIG.PRO.annualPriceCents).replace("$", "\\$")} por ano`)),
    ).toBeInTheDocument();
    expect(
      screen.getByText(`${annualCredits("PRO").toLocaleString("pt-BR")} créditos por ano`),
    ).toBeInTheDocument();
  });

  it("PricingSection links to /signup (visitor) or /dashboard/billing (logged in)", () => {
    const { unmount } = render(<PricingSection isAuthenticated={false} />);
    expect(screen.getByRole("link", { name: /assinar starter/i })).toHaveAttribute("href", "/signup");
    unmount();
    render(<PricingSection isAuthenticated={true} />);
    expect(screen.getByRole("link", { name: /assinar pro/i })).toHaveAttribute("href", "/dashboard/billing");
  });

  it("renders FAQSection with all configured questions", () => {
    render(<FAQSection />);
    for (const item of FAQ_ITEMS) {
      expect(screen.getByRole("button", { name: item.question })).toBeInTheDocument();
    }
    expect(screen.getByText(/Como funcionam os créditos\?/i)).toBeInTheDocument();
  });

  it("FAQ answers only mention prices/credits that match PLAN_CONFIG", () => {
    const all = FAQ_ITEMS.map((i) => i.answer).join(" ");
    expect(all).toContain(`${PLAN_CONFIG.STARTER.monthlyCredits} no Starter`);
    expect(all).toContain(`${PLAN_CONFIG.PRO.monthlyCredits} no Pro`);
  });

  it("renders FinalCtaSection according to auth state", () => {
    const { unmount } = render(<FinalCtaSection isAuthenticated={false} />);
    expect(screen.getByRole("link", { name: /criar conta grátis/i })).toHaveAttribute("href", "/signup");
    unmount();
    render(<FinalCtaSection isAuthenticated={true} />);
    expect(screen.getByRole("link", { name: /ir para o painel/i })).toHaveAttribute("href", "/dashboard");
  });

  it("renders Footer with copyright and legal links, without invented status claims", () => {
    render(<Footer />);
    expect(screen.getAllByText(/Podcast Clipper Studio/i)[0]).toBeInTheDocument();
    expect(screen.queryByText(/All Systems Operational/i)).toBeNull();
    expect(screen.getByRole("link", { name: /política de privacidade/i })).toHaveAttribute("href", "/privacy");
  });
});
