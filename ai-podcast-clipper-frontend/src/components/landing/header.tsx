import Link from "next/link";
import { SparklesIcon, ArrowRightIcon, ChevronDownIcon } from "lucide-react";
import { ThemeToggle } from "~/components/theme-toggle";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "~/components/ui/dropdown-menu";

export function Header({ isAuthenticated }: { isAuthenticated: boolean }) {
  return (
    <header className="sticky top-0 z-50 w-full border-b border-[var(--linha)] bg-[var(--tinta)]/85 backdrop-blur-md">
      <div className="mx-auto flex min-h-16 max-w-6xl flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3 sm:h-16 sm:flex-nowrap sm:px-6 sm:py-0">
        <Link href="/" className="flex items-center gap-2.5 transition-opacity hover:opacity-90">
          <div className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--ouro)]/40 bg-[var(--superficie)] shadow-[0_0_12px_rgba(232,186,82,0.15)]">
            <SparklesIcon className="h-4 w-4 text-[var(--ouro)]" />
          </div>
          <div className="flex items-center gap-2">
            <span className="text-base font-semibold tracking-tight text-[var(--marfim)]">Podcast Clipper</span>
            <span className="rounded-full border border-[var(--linha-2)] bg-[var(--superficie)] px-2 py-0.5 font-mono text-[10px] text-[var(--ouro)] tracking-widest">
              STUDIO
            </span>
          </div>
        </Link>

        {/* Navigation Links */}
        <nav aria-label="Principal" className="hidden items-center gap-6 text-sm text-[var(--fumaca)] md:flex">
          <Link href="/#como-funciona" className="transition-colors hover:text-[var(--marfim)]">
            Como funciona
          </Link>
          <Link href="/#funcionalidades" className="transition-colors hover:text-[var(--marfim)]">
            Funcionalidades
          </Link>
          <Link href="/#precos" className="transition-colors hover:text-[var(--marfim)]">
            Preços
          </Link>
          <Link href="/#faq" className="transition-colors hover:text-[var(--marfim)]">
            Dúvidas
          </Link>
        </nav>

        {/* Action Buttons & Tools */}
        <div className="flex items-center gap-3">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="hidden items-center gap-1 text-sm text-[var(--fumaca)] transition-colors hover:text-[var(--marfim)] md:flex"
              >
                Legal
                <ChevronDownIcon className="h-3.5 w-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              sideOffset={8}
              className="w-56 border-[var(--linha)] bg-[var(--superficie)] p-1.5 text-[var(--marfim)] shadow-xl"
            >
              <DropdownMenuItem
                asChild
                className="cursor-pointer rounded-md px-2.5 py-2 text-xs font-medium text-[var(--marfim)] transition-colors hover:bg-[var(--superficie-2)] hover:text-[var(--ouro)] focus:bg-[var(--superficie-2)] focus:text-[var(--ouro)]"
              >
                <Link href="/terms">Termos de Uso</Link>
              </DropdownMenuItem>
              <DropdownMenuItem
                asChild
                className="cursor-pointer rounded-md px-2.5 py-2 text-xs font-medium text-[var(--marfim)] transition-colors hover:bg-[var(--superficie-2)] hover:text-[var(--ouro)] focus:bg-[var(--superficie-2)] focus:text-[var(--ouro)]"
              >
                <Link href="/privacy">Política de Privacidade</Link>
              </DropdownMenuItem>
              <DropdownMenuItem
                asChild
                className="cursor-pointer rounded-md px-2.5 py-2 text-xs font-medium text-[var(--marfim)] transition-colors hover:bg-[var(--superficie-2)] hover:text-[var(--ouro)] focus:bg-[var(--superficie-2)] focus:text-[var(--ouro)]"
              >
                <Link href="/refund">Política de Reembolso</Link>
              </DropdownMenuItem>
              <DropdownMenuItem
                asChild
                className="cursor-pointer rounded-md px-2.5 py-2 text-xs font-medium text-[var(--marfim)] transition-colors hover:bg-[var(--superficie-2)] hover:text-[var(--ouro)] focus:bg-[var(--superficie-2)] focus:text-[var(--ouro)]"
              >
                <Link href="/contact">Contato</Link>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <ThemeToggle />

          {isAuthenticated ? (
            <Link
              href="/dashboard"
              className="btn-ouro !text-xs !py-1.5 !px-4"
            >
              Ir para o painel
              <ArrowRightIcon className="h-3.5 w-3.5" />
            </Link>
          ) : (
            <>
              <Link
                href="/login"
                className="text-xs font-medium text-[var(--marfim-2)] transition-colors hover:text-[var(--ouro)]"
              >
                Entrar
              </Link>
              <Link
                href="/signup"
                className="btn-ouro !text-xs !py-1.5 !px-4"
              >
                Começar grátis
                <ArrowRightIcon className="h-3.5 w-3.5" />
              </Link>
            </>
          )}
        </div>
      </div>
    </header>
  );
}
