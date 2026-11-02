/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";
import {
  PLAN_CONFIG,
  annualMonthlyEquivalentCents,
  formatUsd,
} from "~/config/plans";

/**
 * Integração HTTP real contra a landing "/" (mesmo padrão de
 * `legal-pages.test.ts`: exige o Next.js de pé em TEST_BASE_URL ou
 * localhost:3000). Usa só seletores estáveis (id das seções, headings e
 * textos de plano) para servir de base a um teste e2e com navegador.
 */
describe("Landing page / - Integration Tests", () => {
  const baseUrl = process.env.TEST_BASE_URL || "http://localhost:3000";

  async function getHtml(): Promise<string> {
    const res = await fetch(`${baseUrl}/`, { method: "GET" });
    expect(res.status).toBe(200);
    return res.text();
  }

  it("responde 200 e renderiza o h1 da proposta de valor", async () => {
    const html = await getHtml();
    expect(html).toMatch(/<h1[^>]*>/);
    expect(html).toMatch(/clipes verticais prontos para publicar/i);
  });

  it("expõe as seções âncora na ordem da página", async () => {
    const html = await getHtml();
    const ids = ["como-funciona", "funcionalidades", "demo", "precos", "por-que-nos", "faq", "comecar"];
    let last = -1;
    for (const id of ids) {
      const idx = html.indexOf(`id="${id}"`);
      expect(idx, `seção #${id} ausente`).toBeGreaterThan(-1);
      expect(idx, `seção #${id} fora de ordem`).toBeGreaterThan(last);
      last = idx;
    }
  });

  it("mostra os preços e créditos de PLAN_CONFIG (mesma fonte do checkout)", async () => {
    const html = await getHtml();
    expect(html).toContain(formatUsd(PLAN_CONFIG.STARTER.monthlyPriceCents));
    expect(html).toContain(formatUsd(PLAN_CONFIG.PRO.monthlyPriceCents));
    expect(html).toMatch(new RegExp(`${PLAN_CONFIG.STARTER.monthlyCredits} créditos`));
    expect(html).toMatch(new RegExp(`${PLAN_CONFIG.PRO.monthlyCredits} créditos`));
    // O preço anual só aparece após o toggle (client), mas o valor está no config.
    expect(annualMonthlyEquivalentCents("STARTER")).toBeGreaterThan(0);
  });

  it("visitante anônimo recebe CTAs para /signup", async () => {
    const html = await getHtml();
    expect(html).toContain('href="/signup"');
  });

  it("não contém afirmações sem base removidas da landing", async () => {
    const html = await getHtml();
    expect(html).not.toMatch(/viral score|hook score|enterprise|white-label|All Systems Operational/i);
  });
});
