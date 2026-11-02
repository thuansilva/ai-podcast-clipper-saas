import {
  NORMAL_MAX_DURATION_SECONDS,
  STUDIO_MAX_DURATION_SECONDS,
} from "~/domain/services/plan-policy.service";

/**
 * Fonte única dos números comerciais dos planos (cota de créditos, preços e
 * limite de duração por vídeo). Consumida por:
 * - a landing (`PricingSection`, tabela comparativa) e a tela de billing;
 * - `PlanCatalogService` (créditos por plano / preço de referência de estorno).
 *
 * Sem dependências de `~/env`, para poder ser importada por componentes
 * client. Os price IDs do Stripe continuam em `src/env.js` (são segredos de
 * ambiente); aqui ficam apenas os valores exibidos e usados em cálculos.
 */
export type PlanKey = "STARTER" | "PRO";
export type PlanBillingPeriod = "monthly" | "annual";

export interface PlanConfig {
  key: PlanKey;
  name: string;
  monthlyCredits: number;
  /** Preço mensal em centavos de dólar. */
  monthlyPriceCents: number;
  /** Preço do plano anual (cobrado uma vez ao ano), em centavos de dólar. */
  annualPriceCents: number;
  /** Duração máxima de um vídeo para o plano (ver PlanPolicyService). */
  maxVideoSeconds: number;
}

export const PLAN_CONFIG: Record<PlanKey, PlanConfig> = {
  STARTER: {
    key: "STARTER",
    name: "Starter",
    monthlyCredits: 150,
    monthlyPriceCents: 1500,
    annualPriceCents: 11400,
    maxVideoSeconds: NORMAL_MAX_DURATION_SECONDS,
  },
  PRO: {
    key: "PRO",
    name: "Pro",
    monthlyCredits: 300,
    monthlyPriceCents: 2900,
    annualPriceCents: 22800,
    maxVideoSeconds: STUDIO_MAX_DURATION_SECONDS,
  },
};

/** Créditos concedidos no cadastro (1 crédito = 1 minuto de vídeo). */
export const SIGNUP_FREE_CREDITS = 10;

/** Plano anual: lump sum de 12 cotas mensais. */
export function annualCredits(plan: PlanKey): number {
  return PLAN_CONFIG[plan].monthlyCredits * 12;
}

export function annualMonthlyEquivalentCents(plan: PlanKey): number {
  return Math.round(PLAN_CONFIG[plan].annualPriceCents / 12);
}

/** Economia do anual em relação a 12 mensalidades, em % (arredondada para baixo). */
export function annualSavingsPercent(plan: PlanKey): number {
  const { monthlyPriceCents, annualPriceCents } = PLAN_CONFIG[plan];
  return Math.floor((1 - annualPriceCents / (monthlyPriceCents * 12)) * 100);
}

/** Custo médio, em centavos, de 1 crédito (1 minuto de vídeo processado). */
export function centsPerCredit(plan: PlanKey, period: PlanBillingPeriod): number {
  const cfg = PLAN_CONFIG[plan];
  return period === "monthly"
    ? cfg.monthlyPriceCents / cfg.monthlyCredits
    : cfg.annualPriceCents / annualCredits(plan);
}

export function formatUsd(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

/** Ex.: 7200 -> "2h". */
export function formatMaxHours(seconds: number): string {
  return `${Math.round(seconds / 3600)}h`;
}
