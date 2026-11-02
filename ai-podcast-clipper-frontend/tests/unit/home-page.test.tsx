import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import HomePage from "~/app/page";

vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn().mockResolvedValue({ userId: null }),
}));

describe("HomePage", () => {
  it("renders the full landing page for unauthenticated visitors", async () => {
    const Component = await HomePage();
    render(Component);

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(/clipes verticais prontos para publicar/i);
    expect(screen.getByText(/Veja o reenquadramento inteligente em ação/i)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /^Funcionalidades$/ })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /Planos e preços/i })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /Edição manual vs\. Podcast Clipper/i })).toBeInTheDocument();
  });

  it("passes isAuthenticated=true to sections when user is logged in", async () => {
    const { auth } = await import("@clerk/nextjs/server");
    vi.mocked(auth).mockResolvedValueOnce({ userId: "user_123" } as any);

    const Component = await HomePage();
    render(Component);

    expect(screen.getAllByRole("link", { name: /ir para o painel/i })[0]).toHaveAttribute("href", "/dashboard");
  });
});
