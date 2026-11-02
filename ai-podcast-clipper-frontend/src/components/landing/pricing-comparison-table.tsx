import React from "react";
import { CheckIcon } from "lucide-react";
import {
  PLAN_CONFIG,
  annualCredits,
  formatMaxHours,
} from "~/config/plans";

// Só linhas que existem de fato no produto. Os dois planos têm as mesmas
// funcionalidades; o que muda é a cota de créditos e a duração máxima do vídeo.
const S = PLAN_CONFIG.STARTER;
const P = PLAN_CONFIG.PRO;

const features: {
  category: string;
  items: { name: string; starter: string | boolean; pro: string | boolean }[];
}[] = [
  {
    category: "Volume e limites",
    items: [
      { name: "Créditos por mês", starter: String(S.monthlyCredits), pro: String(P.monthlyCredits) },
      {
        name: "Créditos no plano anual (liberados de uma vez)",
        starter: annualCredits("STARTER").toLocaleString("pt-BR"),
        pro: annualCredits("PRO").toLocaleString("pt-BR"),
      },
      { name: "Duração máxima do vídeo", starter: formatMaxHours(S.maxVideoSeconds), pro: formatMaxHours(P.maxVideoSeconds) },
      { name: "Tamanho máximo do arquivo enviado", starter: "2 GB", pro: "2 GB" },
    ],
  },
  {
    category: "Inteligência artificial",
    items: [
      { name: "Cortes com IA", starter: true, pro: true },
      { name: "Enquadramento 9:16 que acompanha quem fala", starter: true, pro: true },
      { name: "Gênero do conteúdo", starter: true, pro: true },
    ],
  },
  {
    category: "Edição e exportação",
    items: [
      { name: "Cortes manuais e “Adicionar cortes”", starter: true, pro: true },
      { name: "Estilos de legenda", starter: "10 + sem legenda", pro: "10 + sem legenda" },
      { name: "Editor do clipe (título, legenda e transcrição)", starter: true, pro: true },
      { name: "Clipes em 1080×1920, sem marca d'água", starter: true, pro: true },
    ],
  },
];

export function PricingComparisonTable() {
  const renderCell = (val: string | boolean) => {
    // Ícone sozinho não é anunciado por leitores de tela: cada célula
    // booleana leva um texto equivalente (WCAG 1.1.1), oculto visualmente.
    if (typeof val === "boolean") {
      return val ? (
        <>
          <CheckIcon className="h-5 w-5 mx-auto text-[var(--patina)]" aria-hidden="true" />
          <span className="sr-only">Incluído</span>
        </>
      ) : (
        <span className="sr-only">Não incluído</span>
      );
    }
    return <span className="text-sm font-medium">{val}</span>;
  };

  return (
    <section className="py-20 bg-[var(--superficie-2)] border-t border-[var(--linha)]" id="comparacao">
      <div className="mx-auto max-w-4xl px-4 sm:px-6">
        <div className="text-center mb-12">
          <h2 className="text-2xl font-bold tracking-tight text-[var(--marfim)] sm:text-3xl">
            Comparação completa dos planos
          </h2>
          <p className="mt-2 text-sm text-[var(--fumaca)]">
            Veja tudo o que está incluído em cada plano.
          </p>
        </div>

        {/* Rolagem horizontal em telas estreitas: o contêiner precisa ser focável por teclado
            (WCAG 2.1.1) e nomeado como região. */}
        <div
          role="region"
          aria-label="Comparação de funcionalidades por plano"
          tabIndex={0}
          className="overflow-x-auto rounded-2xl border border-[var(--linha)] bg-[var(--superficie)] shadow-lg hide-scrollbar"
        >
          <table className="w-full min-w-[560px] text-left border-collapse">
            <caption className="sr-only">Comparação de funcionalidades por plano</caption>
            <thead>
              <tr className="border-b border-[var(--linha)]">
                <th scope="col" className="p-4 sm:p-6 text-sm font-semibold text-[var(--marfim)] w-1/2">Funcionalidades</th>
                <th scope="col" className="p-4 sm:p-6 text-center text-sm font-semibold text-[var(--marfim)] w-1/4">Starter</th>
                <th scope="col" className="p-4 sm:p-6 text-center text-sm font-bold text-[var(--ouro)] w-1/4">Pro</th>
              </tr>
            </thead>
            <tbody>
              {features.map((section) => (
                <React.Fragment key={section.category}>
                  <tr className="border-b border-[var(--linha)] bg-[var(--tinta)]">
                    <td colSpan={3} className="px-4 sm:px-6 py-3 text-xs font-bold uppercase tracking-wider text-[var(--patina)]">
                      {section.category}
                    </td>
                  </tr>
                  {section.items.map((item) => (
                    <tr key={item.name} className="border-b border-[var(--linha)] transition-colors hover:bg-[var(--superficie-2)]">
                      <th scope="row" className="p-4 px-4 sm:px-6 text-left text-sm text-[var(--marfim-2)] font-medium">
                        {item.name}
                      </th>
                      <td className="p-4 text-center text-[var(--marfim)]">{renderCell(item.starter)}</td>
                      <td className="p-4 text-center text-[var(--marfim)] bg-[var(--ouro)]/5">{renderCell(item.pro)}</td>
                    </tr>
                  ))}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
