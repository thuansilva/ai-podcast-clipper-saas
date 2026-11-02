import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import RootLayout from "~/app/layout";

vi.mock("@clerk/nextjs", () => ({
  ClerkProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("next/font/local", () => ({ default: () => ({ variable: "" }) }));
vi.mock("~/components/ui/sonner", () => ({ Toaster: () => null }));

describe("RootLayout - Accessibility (WCAG 2.1 AA)", () => {
  it("declara o idioma da página como português (WCAG 3.1.1 Language of Page)", () => {
    const html = renderToStaticMarkup(
      <RootLayout>
        <p>conteúdo</p>
      </RootLayout>,
    );
    expect(html).toMatch(/<html[^>]*\slang="pt-BR"/);
  });
});
