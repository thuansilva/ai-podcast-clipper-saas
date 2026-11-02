import { env } from "~/env";
import { InvalidPriceIdError } from "~/domain/errors/invalid-price-id-error";
import type { UserPlan } from "~/domain/entities/user";
import { PLAN_CONFIG, annualCredits } from "~/config/plans";

export type BillingPeriod = "monthly" | "annual";

export interface PlanCatalogEntry {
  plan: UserPlan;
  billingPeriod: BillingPeriod;
  /**
   * Créditos atribuídos quando esse price ID é processado:
   * cota mensal recorrente para planos mensais, lump sum único para planos
   * anuais (ver decisão de produto: "créditos do plano anual em lump sum").
   */
  credits: number;
}

/**
 * PlanCatalog: fonte única da verdade para o mapeamento
 * `Stripe priceId -> { plano, periodicidade, créditos }`.
 *
 * Mantém os 4 price IDs reais e ativos (`src/env.js`) como as únicas chaves
 * válidas. Qualquer price ID fora desse catálogo (desconhecido ou de um
 * produto descontinuado, ex.: pacotes avulsos de créditos) deve lançar
 * `InvalidPriceIdError` explicitamente — nunca cair em um fallback
 * silencioso de plano/créditos.
 */
function buildPlanCatalog(): Map<string, PlanCatalogEntry> {
  return new Map<string, PlanCatalogEntry>([
    [
      env.STRIPE_PRICE_ID_PLAN_STARTER_MONTHLY,
      { plan: "STARTER", billingPeriod: "monthly", credits: PLAN_CONFIG.STARTER.monthlyCredits },
    ],
    [
      env.STRIPE_PRICE_ID_PLAN_STARTER_ANNUAL,
      { plan: "STARTER", billingPeriod: "annual", credits: annualCredits("STARTER") },
    ],
    [
      env.STRIPE_PRICE_ID_PLAN_PRO_MONTHLY,
      { plan: "PRO", billingPeriod: "monthly", credits: PLAN_CONFIG.PRO.monthlyCredits },
    ],
    [
      env.STRIPE_PRICE_ID_PLAN_PRO_ANNUAL,
      { plan: "PRO", billingPeriod: "annual", credits: annualCredits("PRO") },
    ],
  ]);
}

export const PlanCatalogService = {
  /**
   * Resolve um `priceId` do Stripe para o plano/créditos correspondentes.
   * Lança `InvalidPriceIdError` se o price ID não for um dos 4 planos
   * ativos (Starter/Pro x Mensal/Anual).
   */
  resolveByPriceId(priceId: string): PlanCatalogEntry {
    const catalog = buildPlanCatalog();
    const entry = catalog.get(priceId);
    if (!entry) {
      throw new InvalidPriceIdError(priceId);
    }
    return entry;
  },

  /**
   * Créditos mensais "de referência" de um plano, usados apenas como
   * fallback de última instância quando não há price ID disponível (ex.:
   * renovação de assinatura sem registro de `Subscription` persistido).
   * Não contempla o lump sum anual — esse valor só é conhecido via
   * `resolveByPriceId`.
   */
  getDefaultMonthlyCreditsForPlan(plan: UserPlan): number {
    return plan === "PRO"
      ? PLAN_CONFIG.PRO.monthlyCredits
      : PLAN_CONFIG.STARTER.monthlyCredits;
  },

  /**
   * Preço mensal "de referência" (em centavos de dólar) de cada plano,
   * conforme a estrutura de preços documentada em
   * `docs/historico/superpowers/specs/2026-09-14-recurring-subscriptions-and-credit-packs-design.md`
   * (Starter: $15,00/mês; Pro: $29,00/mês). Usado apenas para calcular a
   * fração de créditos de assinatura a revogar quando o Stripe reembolsa
   * ou disputa uma cobrança (ver `CreditPricingService.calculateCreditsToRevokeForRefund`)
   * — não reflete descontos/promoções pontuais nem o preço anual (lump sum).
   */
  getMonthlyPriceCentsForPlan(plan: UserPlan): number {
    return plan === "PRO"
      ? PLAN_CONFIG.PRO.monthlyPriceCents
      : PLAN_CONFIG.STARTER.monthlyPriceCents;
  },
};
