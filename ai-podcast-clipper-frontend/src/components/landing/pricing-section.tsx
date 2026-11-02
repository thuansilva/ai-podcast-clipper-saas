"use client";

import Link from "next/link";
import { CheckIcon, ZapIcon, ShieldCheckIcon } from "lucide-react";
import { useState } from "react";
import {
  PLAN_CONFIG,
  SIGNUP_FREE_CREDITS,
  annualCredits,
  annualMonthlyEquivalentCents,
  annualSavingsPercent,
  centsPerCredit,
  formatMaxHours,
  formatUsd,
  type PlanKey,
} from "~/config/plans";
import { SectionHeading } from "./section-heading";

export interface PricingSectionProps {
  isAuthenticated: boolean;
}

const PLAN_ORDER: PlanKey[] = ["STARTER", "PRO"];

const PLAN_DESCRIPTION: Record<PlanKey, string> = {
  STARTER: "Para testar o fluxo com episódios completos ou começar um canal.",
  PRO: "Para quem publica cortes toda semana e trabalha com episódios mais longos.",
};

const SHARED_FEATURES = [
  "Cortes com IA e cortes manuais",
  "Enquadramento 9:16 que acompanha quem fala",
  "10 estilos de legenda (ou sem legenda)",
  "Editor do clipe e “Adicionar cortes”",
  "Link do YouTube ou upload de até 2 GB",
];

export function PricingSection({ isAuthenticated }: PricingSectionProps) {
  const [isAnnual, setIsAnnual] = useState(false);
  const targetHref = isAuthenticated ? "/dashboard/billing" : "/signup";
  const maxSavings = Math.max(...PLAN_ORDER.map((p) => annualSavingsPercent(p)));

  return (
    <section id="precos" className="border-t border-[var(--linha)] py-20 sm:py-28 bg-[var(--tinta)]">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <SectionHeading
          title="Planos e preços"
          description="1 crédito = 1 minuto de vídeo. Todos os planos incluem tudo; cancele quando quiser."
        />

        <div className="mt-8 flex flex-wrap items-center justify-start gap-3">
          <span className={`text-sm ${!isAnnual ? "font-semibold text-[var(--marfim)]" : "text-[var(--fumaca)]"}`}>
            Mensal
          </span>
          <button
            onClick={() => setIsAnnual(!isAnnual)}
            className="relative inline-flex h-6 w-12 items-center rounded-full bg-[var(--linha-2)] transition-colors motion-reduce:transition-none focus:outline-none focus:ring-2 focus:ring-[var(--ouro)]/50 focus:ring-offset-2 focus:ring-offset-[var(--tinta)] focus-visible:ring-[var(--ouro)]"
            type="button"
            role="switch"
            aria-checked={isAnnual}
            aria-label="Cobrança anual"
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-[var(--ouro)] transition-transform duration-200 ease-in-out motion-reduce:transition-none ${
                isAnnual ? "translate-x-7" : "translate-x-1"
              }`}
            />
          </button>
          <span className={`flex items-center gap-1.5 text-sm ${isAnnual ? "font-semibold text-[var(--marfim)]" : "text-[var(--fumaca)]"}`}>
            Anual
            <span className="rounded-full border border-[var(--ouro)]/40 px-2 py-0.5 text-[10px] font-bold text-[var(--ouro)] uppercase">
              Economize até {maxSavings}%
            </span>
          </span>
        </div>

        <div className="mt-8 max-w-2xl rounded-full border border-[var(--patina)]/30 bg-[var(--superficie)] p-3 text-center shadow-[0_0_20px_rgba(110,198,162,0.06)]">
          <div className="flex items-center justify-center gap-2 text-xs font-mono text-[var(--patina)]">
            <ShieldCheckIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Teste antes: {SIGNUP_FREE_CREDITS} créditos grátis no cadastro, sem cartão</span>
          </div>
        </div>

        <div className="mt-10 max-w-4xl grid grid-cols-1 gap-6 md:grid-cols-2">
          {PLAN_ORDER.map((key) => {
            const plan = PLAN_CONFIG[key];
            const isPopular = key === "PRO";
            const credits = isAnnual ? annualCredits(key) : plan.monthlyCredits;
            const priceCents = isAnnual
              ? annualMonthlyEquivalentCents(key)
              : plan.monthlyPriceCents;
            const perMinute = centsPerCredit(key, isAnnual ? "annual" : "monthly") / 100;

            return (
              <div
                key={key}
                data-testid={`plan-card-${key.toLowerCase()}`}
                className={`relative flex flex-col justify-between rounded-2xl border p-6 transition-all duration-200 motion-reduce:transition-none ${
                  isPopular
                    ? "border-[var(--ouro)] bg-gradient-to-b from-[var(--superficie-2)] to-[var(--superficie)] shadow-[0_0_35px_rgba(232,186,82,0.14)]"
                    : "border-[var(--linha)] bg-[var(--superficie)] hover:border-[var(--linha-2)] hover:bg-[var(--superficie-2)]"
                }`}
              >
                {isPopular && (
                  <div className="absolute -top-3 left-1/2 -translate-x-1/2 rounded-full border border-[var(--ouro)] bg-[var(--ouro)] px-3.5 py-0.5 font-mono text-[10px] font-bold text-[var(--tinta)] uppercase tracking-wider shadow-sm">
                    Mais volume
                  </div>
                )}

                <div>
                  <div className="flex items-baseline justify-between gap-2">
                    <h3 className="text-lg font-semibold text-[var(--marfim)]">{plan.name}</h3>
                    <span className="rounded-full border border-[var(--linha-2)] bg-[var(--tinta)] px-2 py-0.5 font-mono text-[11px] text-[var(--marfim-2)]">
                      {credits.toLocaleString("pt-BR")} créditos {isAnnual ? "por ano" : "por mês"}
                    </span>
                  </div>
                  <p className="mt-2 text-sm leading-relaxed text-[var(--fumaca)]">{PLAN_DESCRIPTION[key]}</p>

                  <div className="mt-6 min-h-[4.5rem]">
                    <div className="flex items-end gap-1">
                      <span className="text-4xl font-bold tracking-tight text-[var(--marfim)]">
                        {formatUsd(priceCents)}
                      </span>
                      <span className="mb-1 text-sm text-[var(--fumaca)]">/mês</span>
                    </div>
                    <p className="mt-1 font-mono text-xs text-[var(--patina)]">
                      {isAnnual
                        ? `Cobrado ${formatUsd(plan.annualPriceCents)} por ano · economia de ${annualSavingsPercent(key)}%`
                        : "Cobrança mensal"}
                    </p>
                    <p className="mt-1 font-mono text-xs text-[var(--fumaca)]">
                      ≈ ${perMinute.toFixed(2)} por minuto de vídeo processado
                    </p>
                  </div>

                  <div className="my-6 border-t border-[var(--linha)]" />

                  <ul className="space-y-2.5 text-sm text-[var(--marfim-2)]">
                    <li className="flex items-start gap-2">
                      <CheckIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--patina)]" aria-hidden="true" />
                      <span>
                        {isAnnual
                          ? `${annualCredits(key).toLocaleString("pt-BR")} créditos liberados de uma vez`
                          : `${plan.monthlyCredits} créditos renovados todo mês`}{" "}
                        (minutos de vídeo)
                      </span>
                    </li>
                    <li className="flex items-start gap-2">
                      <CheckIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--patina)]" aria-hidden="true" />
                      <span>Vídeos de até {formatMaxHours(plan.maxVideoSeconds)} de duração</span>
                    </li>
                    {SHARED_FEATURES.map((feat) => (
                      <li key={feat} className="flex items-start gap-2">
                        <CheckIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--patina)]" aria-hidden="true" />
                        <span>{feat}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="mt-8">
                  <Link
                    href={targetHref}
                    className={isPopular ? "btn-ouro !w-full !text-sm !py-2.5" : "btn-linha !w-full !text-sm !py-2.5"}
                  >
                    <ZapIcon className="h-3.5 w-3.5" aria-hidden="true" />
                    Assinar {plan.name}
                  </Link>
                </div>
              </div>
            );
          })}
        </div>

        <p className="mt-8 text-center text-sm text-[var(--fumaca)]">
          Precisa de um volume maior ou tem alguma dúvida?{" "}
          <Link href="/contact" className="text-[var(--ouro)] underline underline-offset-4 hover:text-[var(--marfim)]">
            Fale com a gente
          </Link>
          .
        </p>
      </div>
    </section>
  );
}
