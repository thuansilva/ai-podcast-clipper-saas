"use client";

import { useId, useState } from "react";
import { ChevronDownIcon } from "lucide-react";
import { FAQ_ITEMS } from "~/config/faq";
import { SectionHeading } from "./section-heading";

export function FAQSection() {
  const [openIndex, setOpenIndex] = useState<number | null>(0);
  // useId evita colisão de ids se o FAQ for renderizado mais de uma vez na página.
  const baseId = useId();
  const faqs = FAQ_ITEMS;

  return (
    <section id="faq" className="border-t border-[var(--linha)] py-20 sm:py-28 bg-[var(--tinta)]">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <SectionHeading title="Perguntas frequentes" />

        <div className="mt-10 max-w-3xl space-y-3">
          {faqs.map((faq, idx) => {
            const isOpen = openIndex === idx;
            const questionId = `${baseId}-question-${idx}`;
            const panelId = `${baseId}-panel-${idx}`;
            return (
              <div
                key={idx}
                className="overflow-hidden rounded-xl border border-[var(--linha)] bg-[var(--superficie)] transition-all duration-200 hover:border-[var(--linha-2)]"
              >
                <button
                  id={questionId}
                  type="button"
                  onClick={() => setOpenIndex(isOpen ? null : idx)}
                  className="flex w-full items-center justify-between p-4 text-left text-sm font-medium text-[var(--marfim)] transition-colors hover:text-[var(--ouro)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ouro)]"
                  aria-expanded={isOpen}
                  aria-controls={panelId}
                >
                  <span>{faq.question}</span>
                  <ChevronDownIcon
                    aria-hidden="true"
                    className={`h-4 w-4 text-[var(--fumaca)] transition-transform duration-200 motion-reduce:transition-none ${
                      isOpen ? "rotate-180 text-[var(--ouro)]" : ""
                    }`}
                  />
                </button>
                {/* Painel sempre no DOM (oculto quando fechado) para que
                    aria-controls aponte para um elemento existente (WCAG 4.1.2). */}
                <div
                  id={panelId}
                  role="region"
                  aria-labelledby={questionId}
                  hidden={!isOpen}
                  className="border-t border-[var(--linha)] px-4 py-3.5 text-sm leading-relaxed text-[var(--marfim-2)] bg-[var(--superficie-2)]/60"
                >
                  {faq.answer}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
