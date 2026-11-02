import Link from "next/link";
import { SIGNUP_FREE_CREDITS } from "~/config/plans";

export function FinalCtaSection({ isAuthenticated }: { isAuthenticated: boolean }) {
  return (
    <section id="comecar" className="border-t border-[var(--linha)] py-20 sm:py-28">
      <div className="mx-auto max-w-3xl rounded-2xl border border-[var(--ouro)]/30 bg-[var(--superficie)] px-6 py-12 text-center shadow-[0_0_35px_rgba(232,186,82,0.08)] sm:px-10">
        <h2 className="text-2xl font-semibold tracking-tight text-[var(--marfim)] sm:text-3xl">
          Seu próximo episódio já pode virar clipes
        </h2>
        <p className="mx-auto mt-3 max-w-xl text-sm leading-relaxed text-[var(--marfim-2)]">
          {isAuthenticated
            ? "Envie um novo episódio e acompanhe o processamento pelo painel."
            : `Crie sua conta e teste o fluxo completo com ${SIGNUP_FREE_CREDITS} minutos grátis. Não pedimos cartão de crédito.`}
        </p>
        <Link
          href={isAuthenticated ? "/dashboard" : "/signup"}
          className="btn-ouro mt-8 inline-flex !py-3.5 !px-8 text-sm"
        >
          {isAuthenticated ? "Ir para o painel →" : "Criar conta grátis →"}
        </Link>
      </div>
    </section>
  );
}
