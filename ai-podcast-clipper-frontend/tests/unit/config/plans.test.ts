import { describe, it, expect } from "vitest";
import {
  PLAN_CONFIG,
  SIGNUP_FREE_CREDITS,
  annualCredits,
  annualMonthlyEquivalentCents,
  annualSavingsPercent,
  formatUsd,
  centsPerCredit,
} from "~/config/plans";
import { PlanCatalogService } from "~/application/services/plan-catalog.service";
import { PlanPolicyService } from "~/domain/services/plan-policy.service";

describe("PLAN_CONFIG (fonte única de preços e cotas)", () => {
  it("tem os valores comerciais vigentes", () => {
    expect(PLAN_CONFIG.STARTER).toMatchObject({
      monthlyCredits: 150,
      monthlyPriceCents: 1500,
      annualPriceCents: 11400,
    });
    expect(PLAN_CONFIG.PRO).toMatchObject({
      monthlyCredits: 300,
      monthlyPriceCents: 2900,
      annualPriceCents: 22800,
    });
    expect(SIGNUP_FREE_CREDITS).toBe(10);
  });

  it("deriva créditos anuais, equivalente mensal e economia", () => {
    expect(annualCredits("STARTER")).toBe(1800);
    expect(annualCredits("PRO")).toBe(3600);
    expect(annualMonthlyEquivalentCents("STARTER")).toBe(950);
    expect(annualMonthlyEquivalentCents("PRO")).toBe(1900);
    // 1 - 11400/18000 = 36,7% ; 1 - 22800/34800 = 34,5% (arredonda para baixo)
    expect(annualSavingsPercent("STARTER")).toBe(36);
    expect(annualSavingsPercent("PRO")).toBe(34);
  });

  it("formata dólares e calcula custo por crédito", () => {
    expect(formatUsd(1500)).toBe("$15.00");
    expect(formatUsd(950)).toBe("$9.50");
    expect(centsPerCredit("STARTER", "monthly")).toBeCloseTo(10, 5);
    expect(centsPerCredit("PRO", "annual")).toBeCloseTo(6.33, 2);
  });

  it("concorda com o PlanCatalogService (créditos e preço de referência) e com a política de duração", () => {
    expect(PlanCatalogService.getDefaultMonthlyCreditsForPlan("STARTER")).toBe(
      PLAN_CONFIG.STARTER.monthlyCredits,
    );
    expect(PlanCatalogService.getDefaultMonthlyCreditsForPlan("PRO")).toBe(
      PLAN_CONFIG.PRO.monthlyCredits,
    );
    expect(PlanCatalogService.getMonthlyPriceCentsForPlan("STARTER")).toBe(
      PLAN_CONFIG.STARTER.monthlyPriceCents,
    );
    expect(PlanCatalogService.getMonthlyPriceCentsForPlan("PRO")).toBe(
      PLAN_CONFIG.PRO.monthlyPriceCents,
    );
    expect(PLAN_CONFIG.STARTER.maxVideoSeconds).toBe(
      PlanPolicyService.getMaxDurationForPlan("STARTER"),
    );
    expect(PLAN_CONFIG.PRO.maxVideoSeconds).toBe(
      PlanPolicyService.getMaxDurationForPlan("PRO"),
    );
  });
});
