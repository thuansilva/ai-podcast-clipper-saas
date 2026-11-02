import { CheckIcon, XIcon } from "lucide-react";
import {
  PLAN_CONFIG,
  centsPerCredit,
  formatUsd,
} from "~/config/plans";
import { SectionHeading } from "./section-heading";

// Comparação qualitativa: não publicamos tempos nem custos de edição manual
// porque não temos medição própria. O único número é o custo por crédito,
// calculado a partir de PLAN_CONFIG.
const COMPARISONS = [
  {
    metric: "Achar os melhores momentos",
    manual: "Assistir ao episódio inteiro e anotar os tempos à mão",
    clipper: "A IA lê a transcrição e sugere os trechos, com título e justificativa",
  },
  {
    metric: "Formato vertical",
    manual: "Reenquadrar quadro a quadro para seguir quem fala",
    clipper: "Enquadramento 9:16 que acompanha quem está falando, automático",
  },
  {
    metric: "Legendas",
    manual: "Transcrever, revisar e sincronizar manualmente",
    clipper: "Transcrição automática e legendas queimadas em 10 estilos; você corrige o que quiser",
  },
  {
    metric: "Mais cortes do mesmo episódio",
    manual: "Reabrir o projeto e repetir o trabalho",
    clipper: "“Adicionar cortes” gera novos clipes sem apagar os anteriores",
  },
  {
    metric: "Custo",
    manual: "Horas do seu tempo ou o orçamento de um editor",
    clipper: `1 crédito por minuto de vídeo; planos a partir de ${formatUsd(PLAN_CONFIG.STARTER.monthlyPriceCents)}/mês`,
  },
];

export function ComparisonSection() {
  const starterPerMinute = centsPerCredit("STARTER", "monthly") / 100;
  const proPerMinute = centsPerCredit("PRO", "monthly") / 100;

  return (
    <section id="por-que-nos" className="border-t border-[var(--linha)] py-20 sm:py-28">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <SectionHeading
          title="Edição manual vs. Podcast Clipper"
          description={`O que você paga é o trabalho repetitivo que deixa de fazer. Cada minuto processado sai em média por $${starterPerMinute.toFixed(2)} (Starter) e $${proPerMinute.toFixed(2)} (Pro) nos planos mensais, e menos no anual.`}
        />

        <div className="mt-12 overflow-hidden rounded-xl border border-[var(--linha)] bg-[var(--superficie)] shadow-[0_0_30px_rgba(0,0,0,0.5)]">
          <div
            aria-hidden="true"
            className="hidden border-b border-[var(--linha)] bg-[var(--superficie-2)] p-4 font-mono text-xs md:grid md:grid-cols-12"
          >
            <div className="md:col-span-4 font-semibold uppercase text-[var(--marfim)]">Etapa</div>
            <div className="md:col-span-4 uppercase text-[var(--fumaca)]">Edição manual</div>
            <div className="md:col-span-4 font-semibold uppercase text-[var(--ouro)]">Com o Podcast Clipper</div>
          </div>

          <ul className="divide-y divide-[var(--linha)]">
            {COMPARISONS.map((item) => (
              <li
                key={item.metric}
                className="grid grid-cols-1 items-start gap-2 p-4 text-sm transition-colors hover:bg-[var(--superficie-2)]/50 md:grid-cols-12 md:gap-0"
              >
                <div className="font-medium text-[var(--marfim)] md:col-span-4">{item.metric}</div>
                <div className="flex items-start gap-2 text-[var(--fumaca)] md:col-span-4 md:pr-4">
                  <XIcon className="mt-0.5 h-4 w-4 shrink-0 text-[var(--cobre)]/80" aria-hidden="true" />
                  <span>
                    <span className="sr-only">Edição manual: </span>
                    {item.manual}
                  </span>
                </div>
                <div className="flex items-start gap-2 font-medium text-[var(--marfim)] md:col-span-4">
                  <CheckIcon className="mt-0.5 h-4 w-4 shrink-0 text-[var(--patina)]" aria-hidden="true" />
                  <span>
                    <span className="sr-only">Com o Podcast Clipper: </span>
                    {item.clipper}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
