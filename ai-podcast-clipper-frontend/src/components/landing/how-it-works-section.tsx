import { SectionHeading } from "./section-heading";

const STEPS = [
  {
    title: "Envie o episódio",
    text: "Cole o link do YouTube ou envie o arquivo e escolha o estilo da legenda.",
  },
  {
    title: "A IA corta por você",
    text: "Ela transcreve, acha os trechos com mais gancho e reenquadra em 9:16.",
  },
  {
    title: "Revise e publique",
    text: "Ajuste título e legenda no painel e baixe clipes prontos para Reels, TikTok e Shorts.",
  },
];

export function HowItWorksSection() {
  return (
    <section id="como-funciona" className="border-t border-[var(--linha)] py-20 sm:py-28">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <SectionHeading title="Como funciona" description="Do episódio ao clipe em três passos." />

        <ol className="mt-12 grid grid-cols-1 gap-10 sm:mt-16 md:grid-cols-3 md:gap-12">
          {STEPS.map((step, idx) => (
            <li key={step.title} className="md:border-t md:border-[var(--linha)] md:pt-6">
              <span
                aria-hidden="true"
                className="font-mono text-4xl font-light tabular-nums text-[var(--ouro)]"
              >
                {String(idx + 1).padStart(2, "0")}
              </span>
              <h3 className="mt-3 text-lg font-semibold text-[var(--marfim)]">{step.title}</h3>
              <p className="mt-2 max-w-xs text-sm leading-relaxed text-[var(--marfim-2)]">
                {step.text}
              </p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
