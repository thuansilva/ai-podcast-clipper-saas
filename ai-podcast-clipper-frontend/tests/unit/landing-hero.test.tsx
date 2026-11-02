import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { Header } from "~/components/landing/header";
import { HeroSection } from "~/components/landing/hero-section";
import { ProductPreview } from "~/components/landing/product-preview";

describe("Landing Top Components", () => {
  it("renders Header with login/signup when unauthenticated", () => {
    render(<Header isAuthenticated={false} />);
    expect(screen.getByRole("link", { name: /entrar/i })).toHaveAttribute("href", "/login");
    expect(screen.getByRole("link", { name: /começar grátis/i })).toHaveAttribute("href", "/signup");
  });

  it("renders Header with dashboard link when authenticated", () => {
    render(<Header isAuthenticated={true} />);
    expect(screen.getByRole("link", { name: /ir para o painel/i })).toHaveAttribute("href", "/dashboard");
  });

  it("renders HeroSection with impactful headline and CTAs", () => {
    render(<HeroSection isAuthenticated={false} />);
    expect(screen.getByRole("heading", { level: 1, name: /clipes verticais prontos para publicar/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /ganhar 10 créditos grátis/i })).toHaveAttribute("href", "/signup");
  });

  it("renders ProductPreview with 9:16 mockup, without invented scores", () => {
    render(<ProductPreview />);
    expect(screen.getByText(/CLIPE \(9:16 VERTICAL\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Trecho sugerido pela IA/i)).toBeInTheDocument();
    expect(screen.queryByText(/viral score|hook score|60 fps/i)).toBeNull();
    expect(screen.getByRole("button", { name: "Viral Bold" })).toHaveAttribute("aria-pressed", "true");
  });
});
