import {
  PLAN_CONFIG,
  SIGNUP_FREE_CREDITS,
  formatMaxHours,
} from "~/config/plans";

export interface FAQItem {
  question: string;
  answer: string;
}

// Respostas conferidas contra o código/RF (ver docs/arquitetura/visao-jornada-usuario.md,
// seção "Landing page"). Se mudar o comportamento, atualize aqui junto.
export const FAQ_ITEMS: FAQItem[] = [
  {
    question: "Como funcionam os créditos?",
    answer: `1 crédito equivale a 1 minuto de vídeo processado (arredondado para cima). Um episódio de 45 minutos custa 45 créditos no modo automático; nos cortes manuais, você paga só pela duração dos cortes. Os créditos são reservados quando o processamento começa e só são consumidos se ele terminar com sucesso.`,
  },
  {
    question: "E se o processamento falhar, perco os créditos?",
    answer:
      "Não. Se o processamento falhar de vez, os créditos reservados são devolvidos ao seu saldo. Se o YouTube bloquear o download do vídeo, o download acontece antes da reserva, então nada é cobrado.",
  },
  {
    question: "Os créditos da assinatura acumulam de um mês para o outro?",
    answer: `Não. Os créditos da assinatura são renovados a cada ciclo (${PLAN_CONFIG.STARTER.monthlyCredits} no Starter e ${PLAN_CONFIG.PRO.monthlyCredits} no Pro, por mês). No plano anual, você recebe os créditos dos 12 meses de uma vez. Os ${SIGNUP_FREE_CREDITS} créditos grátis do cadastro são seus para testar o fluxo completo.`,
  },
  {
    question: "Quais fontes de vídeo posso usar?",
    answer: `Você pode colar o link de um vídeo do YouTube ou enviar o arquivo (MP4, MOV, MKV, WebM, AVI ou MPEG) de até 2 GB. O limite de duração é de ${formatMaxHours(PLAN_CONFIG.STARTER.maxVideoSeconds)} por vídeo no Starter e ${formatMaxHours(PLAN_CONFIG.PRO.maxVideoSeconds)} no Pro.`,
  },
  {
    question: "O YouTube não consegue baixar meu vídeo. O que faço?",
    answer:
      "Às vezes o YouTube bloqueia downloads automáticos. Quando isso acontece, avisamos na tela, não cobramos nenhum crédito e você pode enviar o arquivo do vídeo pela aba “Enviar arquivo”.",
  },
  {
    question: "Em quais idiomas funciona a transcrição?",
    answer:
      "O português é o idioma padrão e o inglês vem em seguida. Outros idiomas são detectados automaticamente quando o sistema tem confiança, mas a qualidade da transcrição e das legendas pode variar. Você pode corrigir o texto de cada clipe no editor.",
  },
  {
    question: "O enquadramento sempre segue o rosto de quem fala?",
    answer:
      "Ele acompanha quem está falando em quadro. Quando nenhum rosto está falando (por exemplo, num plano aberto com várias pessoas em silêncio), mostramos o vídeo inteiro sobre um fundo desfocado em vez de forçar um corte.",
  },
  {
    question: "Posso personalizar as legendas?",
    answer:
      "Sim. Você escolhe entre 10 estilos de legenda (ou nenhum) ao criar o projeto, pode trocar o estilo de cada clipe e corrigir o texto da transcrição no editor.",
  },
  {
    question: "Posso gerar mais cortes de um episódio que já processei?",
    answer:
      "Sim. Em “Adicionar cortes” você escolhe um novo trecho (manual ou por IA) sem apagar os clipes anteriores, e paga só pelo trecho novo. Em vídeos enviados por upload, isso vale enquanto o arquivo original ainda está guardado (1 dia); depois, é preciso enviá-lo de novo.",
  },
  {
    question: "Como funcionam os cortes manuais e o gênero do conteúdo?",
    answer:
      "Nos cortes manuais você marca início e fim (até 60 segundos por corte) e processa só aquele trecho; os créditos cobrem apenas a duração dos cortes. Ao criar o projeto, você também pode informar o gênero do episódio (humor, perguntas e respostas, jogos ou outro) para a IA ajustar o que procura.",
  },
  {
    question: "Existe teste grátis?",
    answer: `Sim. Todo cadastro novo recebe ${SIGNUP_FREE_CREDITS} créditos (${SIGNUP_FREE_CREDITS} minutos de vídeo) para testar, sem precisar de cartão de crédito.`,
  },
  {
    question: "Como excluo minha conta e meus dados?",
    answer:
      "Em Cobrança, no painel, você pode excluir a conta. Cancelamos a assinatura e apagamos seus vídeos, clipes e as transcrições guardadas. Nossos registros técnicos não guardam seu e-mail nem o conteúdo dos vídeos.",
  },
];
