import {
  WandSparklesIcon,
  ScanFaceIcon,
  CaptionsIcon,
  UploadCloudIcon,
  ScissorsIcon,
  PlusCircleIcon,
  TagIcon,
  LanguagesIcon,
  PencilLineIcon,
  CoinsIcon,
  ShieldCheckIcon,
  type LucideIcon,
} from "lucide-react";
import { SectionHeading } from "./section-heading";

interface Feature {
  icon: LucideIcon;
  title: string;
  text: string;
}

// Cada item tem lastro no código/RF (ver docs/arquitetura/visao-jornada-usuario.md,
// seção "Landing page"). Não adicione aqui nada que ainda não esteja implementado.
// Os detalhes (créditos, privacidade, idioma, prazo de 1 dia do upload) ficam no FAQ.
export const HIGHLIGHTS: Feature[] = [
  {
    icon: WandSparklesIcon,
    title: "Cortes com IA",
    text: "A IA lê a transcrição e sugere os trechos com mais gancho, cada um com título e justificativa.",
  },
  {
    icon: ScanFaceIcon,
    title: "Enquadramento em quem fala",
    text: "Vídeo 9:16 centralizado em quem fala. Quando nenhum rosto está falando em quadro, mostramos o vídeo inteiro sobre fundo desfocado.",
  },
  {
    icon: CaptionsIcon,
    title: "Legendas com 10 estilos",
    text: "Legendas queimadas e sincronizadas com a fala, em estilos prontos. Prefere sem legenda? É só desligar.",
  },
];

export const ALSO_INCLUDED: Feature[] = [
  { icon: UploadCloudIcon, title: "YouTube ou upload direto", text: "Link ou arquivo de até 2 GB." },
  { icon: ScissorsIcon, title: "Cortes manuais", text: "Marque início e fim, até 60 s." },
  { icon: PlusCircleIcon, title: "Adicione cortes depois", text: "Sem apagar os anteriores." },
  { icon: TagIcon, title: "Gênero do conteúdo", text: "Humor, jogos, perguntas e respostas." },
  { icon: LanguagesIcon, title: "Transcrição em português", text: "Inglês e outros idiomas também." },
  { icon: PencilLineIcon, title: "Editor do clipe", text: "Título, legenda e texto palavra a palavra." },
  { icon: CoinsIcon, title: "Créditos transparentes", text: "1 crédito = 1 minuto de vídeo." },
  { icon: ShieldCheckIcon, title: "Privacidade", text: "Exclua a conta e apagamos seus dados." },
];

export const FEATURES: Feature[] = [...HIGHLIGHTS, ...ALSO_INCLUDED];

export function FeaturesSection() {
  return (
    <section id="funcionalidades" className="border-t border-[var(--linha)] py-20 sm:py-28">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <SectionHeading
          title="Funcionalidades"
          description="Todos os planos têm tudo. Muda só o volume de créditos e o tamanho máximo do vídeo."
        />

        <ul className="mt-12 grid grid-cols-1 gap-10 sm:mt-16 md:grid-cols-3 md:gap-12">
          {HIGHLIGHTS.map((item) => (
            <li key={item.title}>
              <item.icon aria-hidden="true" className="h-6 w-6 text-[var(--ouro)]" strokeWidth={1.5} />
              <h3 className="mt-5 text-xl font-semibold tracking-tight text-[var(--marfim)]">
                {item.title}
              </h3>
              <p className="mt-3 text-sm leading-relaxed text-[var(--marfim-2)]">{item.text}</p>
            </li>
          ))}
        </ul>

        <div className="mt-16 border-t border-[var(--linha)] pt-10 sm:mt-20">
          <h3 className="font-mono text-xs tracking-wider text-[var(--marfim-2)] uppercase">
            Também incluso
          </h3>
          <ul className="mt-8 grid grid-cols-1 gap-x-12 gap-y-6 sm:grid-cols-2 lg:grid-cols-3">
            {ALSO_INCLUDED.map((item) => (
              <li key={item.title} className="flex items-start gap-3">
                <item.icon
                  aria-hidden="true"
                  className="mt-0.5 h-4 w-4 shrink-0 text-[var(--ouro)]"
                  strokeWidth={1.5}
                />
                <p className="text-sm text-[var(--marfim-2)]">
                  <strong className="font-medium text-[var(--marfim)]">{item.title}.</strong>{" "}
                  {item.text}
                </p>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
