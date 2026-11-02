"use client";

import { useEffect, useState } from "react";
import { ArrowLeftIcon, CheckIcon, Coins, Layers } from "lucide-react";
import Link from "next/link";
import { toast } from "sonner";
import {
  createCheckoutSession,
  getUserBillingData,
  type PriceId,
  type UserBillingData,
} from "~/actions/stripe";
import { handleServerActionError } from "~/lib/handle-server-action-error";
import { ActiveSubscriptionCard } from "~/components/billing/active-subscription-card";
import { DeleteAccountSection } from "~/components/dashboard/delete-account-section";
import {
  PricingToggleTabs,
  type PricingTab,
} from "~/components/billing/pricing-toggle-tabs";
import { Button } from "~/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "~/components/ui/card";
import { cn } from "~/lib/utils";
import {
  PLAN_CONFIG,
  annualCredits,
  annualMonthlyEquivalentCents,
  annualSavingsPercent,
  formatUsd,
} from "~/config/plans";

interface PricingPlan {
  title: string;
  price: string;
  period?: string;
  strikethroughPrice?: string;
  description: string;
  features: string[];
  buttonText: string;
  isPopular?: boolean;
  savePercentage?: string;
  priceId: PriceId;
}

const monthlyPlans: PricingPlan[] = [
  {
    title: "Starter",
    price: formatUsd(PLAN_CONFIG.STARTER.monthlyPriceCents),
    period: "/ mês",
    description: "Ideal para criadores testando a plataforma",
    features: [
      `${PLAN_CONFIG.STARTER.monthlyCredits} créditos renovados todo mês`,
      "Rastreamento facial inteligente (LR-ASD)",
      "Legendas dinâmicas 1080p 60fps",
      "Download sem marca d'água",
    ],
    buttonText: "Assinar Starter Mensal",
    priceId: "starter_monthly",
  },
  {
    title: "Pro",
    price: formatUsd(PLAN_CONFIG.PRO.monthlyPriceCents),
    period: "/ mês",
    description: "Para clippers e criadores frequentes",
    features: [
      `${PLAN_CONFIG.PRO.monthlyCredits} créditos renovados todo mês`,
      "Fila prioritária na GPU (Renderização Rápida)",
      "Rastreamento facial inteligente",
      "Suporte prioritário",
    ],
    buttonText: "Assinar Pro Mensal",
    isPopular: true,
    priceId: "pro_monthly",
  },
];

const annualPlans: PricingPlan[] = [
  {
    title: "Starter",
    price: formatUsd(annualMonthlyEquivalentCents("STARTER")),
    period: "/ mês",
    strikethroughPrice: formatUsd(PLAN_CONFIG.STARTER.monthlyPriceCents),
    description: `Cobrado ${formatUsd(PLAN_CONFIG.STARTER.annualPriceCents)} anualmente. Economize com o plano anual.`,
    features: [
      `${annualCredits("STARTER").toLocaleString("pt-BR")} créditos (${PLAN_CONFIG.STARTER.monthlyCredits}/mês)`,
      "Rastreamento facial inteligente (LR-ASD)",
      "Legendas dinâmicas 1080p 60fps",
      "Download sem marca d'água",
    ],
    buttonText: "Assinar Starter Anual",
    priceId: "starter_annual",
  },
  {
    title: "Pro",
    price: formatUsd(annualMonthlyEquivalentCents("PRO")),
    period: "/ mês",
    strikethroughPrice: formatUsd(PLAN_CONFIG.PRO.monthlyPriceCents),
    description: `Cobrado ${formatUsd(PLAN_CONFIG.PRO.annualPriceCents)} anualmente. A escolha mais econômica.`,
    features: [
      `${annualCredits("PRO").toLocaleString("pt-BR")} créditos (${PLAN_CONFIG.PRO.monthlyCredits}/mês)`,
      "Fila prioritária na GPU (Renderização Rápida)",
      "Rastreamento facial inteligente",
      "Suporte prioritário",
    ],
    buttonText: "Assinar Pro Anual",
    isPopular: true,
    savePercentage: `Economize ${annualSavingsPercent("PRO")}%`,
    priceId: "pro_annual",
  },
];

function PricingCard({ plan }: { plan: PricingPlan }) {
  const handleCheckout = async () => {
    try {
      await createCheckoutSession(plan.priceId);
    } catch (error) {
      handleServerActionError(error, () => {
        toast.error("Erro ao iniciar sessão de checkout. Tente novamente.");
      });
    }
  };

  return (
    <Card
      className={cn(
        "relative flex flex-col justify-between rounded-2xl border p-6 transition-all duration-200",
        plan.isPopular
          ? "border-[var(--ouro)] bg-gradient-to-b from-[var(--superficie-2)] to-[var(--superficie)] shadow-[0_0_35px_rgba(232,186,82,0.14)]"
          : "border-[var(--linha)] bg-[var(--superficie)] hover:border-[var(--linha-2)] hover:bg-[var(--superficie-2)]",
      )}
    >
      {plan.isPopular && (
        <div className="bg-[var(--ouro)] text-[var(--tinta)] absolute -top-3 left-1/2 -translate-x-1/2 rounded-full px-3.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider shadow-sm">
          Mais Popular
        </div>
      )}

      <CardHeader className="flex-1 p-0 pb-6">
        <div className="flex items-center justify-between">
          <CardTitle className="text-lg font-semibold text-[var(--marfim)]">
            {plan.title}
          </CardTitle>
          {plan.savePercentage && (
            <span className="rounded-full bg-[var(--patina)]/15 px-2.5 py-0.5 font-mono text-[10px] font-bold text-[var(--patina)]">
              {plan.savePercentage}
            </span>
          )}
        </div>

        <div className="mt-3 flex items-baseline gap-1.5">
          {plan.strikethroughPrice && (
            <span className="line-through text-lg font-normal text-[var(--fumaca)]">
              {plan.strikethroughPrice}
            </span>
          )}
          <span className="text-4xl font-bold text-[var(--marfim)]">
            {plan.price}
          </span>
          {plan.period && (
            <span className="text-xs text-[var(--fumaca)] font-medium">
              {plan.period}
            </span>
          )}
        </div>

        <CardDescription className="mt-2 text-xs text-[var(--fumaca)] leading-relaxed">
          {plan.description}
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-3 p-0 pb-6 border-t border-[var(--linha)] pt-4">
        <ul className="space-y-2.5 text-xs text-[var(--marfim-2)]">
          {plan.features.map((feature, index) => (
            <li key={index} className="flex items-center gap-2">
              <CheckIcon className="text-[var(--patina)] size-3.5 shrink-0" />
              <span>{feature}</span>
            </li>
          ))}
        </ul>
      </CardContent>

      <CardFooter className="p-0">
        <form action={handleCheckout} className="w-full">
          <Button
            type="submit"
            className={cn(
              "w-full cursor-pointer",
              plan.isPopular
                ? "btn-ouro !w-full !py-2.5 !text-xs"
                : "btn-linha !w-full !py-2.5 !text-xs",
            )}
          >
            {plan.buttonText}
          </Button>
        </form>
      </CardFooter>
    </Card>
  );
}

export interface BillingPageProps {
  user?: UserBillingData | null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export default function BillingPage(props: any) {
  const initialUser = (props as BillingPageProps | undefined)?.user;
  // Quando `initialUser` já vem definido (via props, ex.: SSR), ele é a fonte
  // da verdade e é usado diretamente durante a renderização — não precisa de
  // estado nem de efeito para "sincronizar" um valor que já está disponível.
  // `fetchedUser` só é necessário no fallback assíncrono (quando a página é
  // renderizada sem a prop e os dados precisam ser buscados no client).
  const [fetchedUser, setFetchedUser] = useState<UserBillingData | null>(null);
  const [activeTab, setActiveTab] = useState<PricingTab>("monthly");

  useEffect(() => {
    if (initialUser !== undefined) return;
    void getUserBillingData()
      .then((data) => {
        if (data) setFetchedUser(data);
      })
      .catch((err: unknown) => {
        console.error("Erro ao carregar dados de faturamento:", err);
      });
  }, [initialUser]);

  const user = initialUser !== undefined ? initialUser : fetchedUser;

  const totalCredits = user?.credits ?? 0;
  const subscriptionCredits = user?.subscriptionCredits ?? 0;
  const activeSubscription =
    user?.subscription &&
    (user.subscription.status === "active" ||
      user.subscription.status === "past_due")
      ? user.subscription
      : null;

  return (
    <div className="mx-auto flex max-w-5xl flex-col space-y-8 px-4 py-8">
      <div className="relative flex items-center justify-center">
        <Button
          className="absolute top-0 left-0 btn-linha !size-9 !p-0 !rounded-full"
          asChild
          aria-label="Voltar para o painel"
        >
          <Link href="/dashboard">
            <ArrowLeftIcon className="size-4 text-[var(--marfim)]" />
          </Link>
        </Button>
        <div className="space-y-1.5 text-center">
          <h1 className="text-2xl font-bold tracking-tight text-[var(--marfim)] sm:text-4xl">
            Faturamento & Créditos
          </h1>
          <p className="text-xs sm:text-sm text-[var(--fumaca)] max-w-xl mx-auto">
            Escolha o plano ideal para a sua frequência de conteúdo. 
            Cancele quando quiser.
          </p>
        </div>
      </div>

      <div className="rounded-2xl border border-[var(--linha)] bg-[var(--superficie)]/60 p-6 backdrop-blur-xs shadow-sm">
        <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 sm:divide-x sm:divide-[var(--linha)]">
          <div className="flex flex-col items-center text-center sm:items-start sm:text-left sm:pr-4">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--ouro)] uppercase tracking-wider font-mono">
              <Coins className="size-3.5" />
              <span>Saldo Total Disponível</span>
            </div>
            <div className="mt-2 text-3xl font-bold text-[var(--marfim)]">
              {totalCredits}
            </div>
            <p className="mt-1 text-xs text-[var(--fumaca)]">
              Minutos disponíveis para corte
            </p>
          </div>

          <div className="flex flex-col items-center text-center sm:items-start sm:text-left sm:px-6">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--patina)] uppercase tracking-wider font-mono">
              <Layers className="size-3.5" />
              <span>Cota de Assinatura</span>
            </div>
            <div className="mt-2 text-3xl font-bold text-[var(--marfim)]">
              {subscriptionCredits}
            </div>
            <p className="mt-1 text-xs text-[var(--fumaca)]">
              Créditos vinculados ao seu plano
            </p>
          </div>
        </div>
      </div>

      {activeSubscription && (
        <ActiveSubscriptionCard subscription={activeSubscription} />
      )}

      <div className="flex justify-center pt-2">
        <PricingToggleTabs
          activeTab={activeTab}
          onTabChange={setActiveTab}
        />
      </div>

      <div className="grid grid-cols-1 gap-8 md:grid-cols-2 max-w-3xl mx-auto w-full">
        {(activeTab === "monthly" ? monthlyPlans : annualPlans).map((plan) => (
          <PricingCard key={plan.title} plan={plan} />
        ))}
      </div>

      <DeleteAccountSection />
    </div>
  );
}
