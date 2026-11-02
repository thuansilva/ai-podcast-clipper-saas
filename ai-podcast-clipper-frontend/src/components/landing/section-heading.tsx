interface SectionHeadingProps {
  title: string;
  description?: string;
  id?: string;
}

// Cabeçalho único das seções da landing: h2 alinhado à esquerda e, no máximo,
// uma frase de apoio. Sem eyebrow, para a página respirar igual de ponta a ponta.
export function SectionHeading({ title, description, id }: SectionHeadingProps) {
  return (
    <div className="max-w-2xl">
      <h2
        id={id}
        className="text-3xl font-semibold tracking-tight text-[var(--marfim)] sm:text-4xl"
      >
        {title}
      </h2>
      {description ? (
        <p className="mt-4 text-base leading-relaxed text-[var(--marfim-2)]">{description}</p>
      ) : null}
    </div>
  );
}
