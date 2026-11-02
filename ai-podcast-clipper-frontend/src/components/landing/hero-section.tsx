import Link from "next/link";
import { ChevronDownIcon, PlayIcon } from "lucide-react";
import { SIGNUP_FREE_CREDITS } from "~/config/plans";

export function HeroSection({ isAuthenticated }: { isAuthenticated: boolean }) {
  const primaryHref = isAuthenticated ? "/dashboard" : "/signup";
  const primaryText = isAuthenticated
    ? "Ir para o painel →"
    : `Ganhar ${SIGNUP_FREE_CREDITS} créditos grátis →`;

  return (
    <section className="relative overflow-hidden pt-20 pb-16 md:pt-28 md:pb-24">
      <div className="mx-auto max-w-5xl px-4 text-center sm:px-6">
        <div className="inline-flex max-w-full items-center gap-2 rounded-full border border-[var(--linha-2)] bg-[var(--superficie)]/90 px-4 py-1.5 font-mono text-xs text-[var(--marfim-2)] shadow-[0_0_15px_rgba(232,186,82,0.08)]">
          <span
            aria-hidden="true"
            className="h-2 w-2 shrink-0 rounded-full bg-[var(--ouro)] animate-pulse motion-reduce:animate-none"
          />
          <span>IA • ENQUADRAMENTO 9:16 • LEGENDAS</span>
        </div>

        <h1 className="mt-6 text-4xl font-semibold tracking-tight text-[var(--marfim)] sm:text-5xl md:text-6xl md:leading-[1.15]">
          Transforme podcasts longos em <br className="hidden sm:inline" />
          <span className="bg-gradient-to-r from-[var(--ouro)] via-[var(--marfim)] to-[var(--cobre)] bg-clip-text text-transparent">
            clipes verticais prontos para publicar.
          </span>
        </h1>

        <p className="mx-auto mt-6 max-w-2xl text-base leading-relaxed text-[var(--marfim-2)] sm:text-lg">
          Cole o link do YouTube ou envie o arquivo. A IA transcreve, sugere os melhores momentos,
          reenquadra o vídeo em 9:16 acompanhando quem está falando e queima as legendas. Você revisa,
          ajusta e baixa — sem abrir Premiere ou CapCut.
        </p>

        <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row sm:gap-4">
          <Link href={primaryHref} className="btn-ouro w-full sm:w-auto !py-3.5 !px-8 text-sm">
            {primaryText}
          </Link>
          <a href="#demo" className="btn-linha w-full sm:w-auto !py-3.5 !px-6 text-sm">
            <PlayIcon className="h-4 w-4 text-[var(--ouro)]" aria-hidden="true" />
            Ver a transformação
            <ChevronDownIcon className="h-4 w-4 text-[var(--fumaca)]" aria-hidden="true" />
          </a>
        </div>

        <ul className="mt-8 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 font-mono text-xs text-[var(--marfim-2)]">
          <li className="text-[var(--ouro)]">✓ {SIGNUP_FREE_CREDITS} minutos grátis no cadastro</li>
          <li>✓ Sem cartão de crédito para começar</li>
          <li>✓ Clipes em 1080×1920, sem marca d&apos;água</li>
        </ul>
      </div>
    </section>
  );
}
