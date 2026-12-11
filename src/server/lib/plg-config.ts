/**
 * Único ponto dos números do plano da clínica.
 * Preços são PROPOSTA até a decisão do dono do facin. Nada aqui cobra.
 *
 * O radar de mercado vence o plano original no teto e no preço:
 * 50 atendimentos concluídos no mês, 2 acessos no grátis,
 * plano pago proposto a R$ 119,90 (R$ 99,90 no ano) e
 * profissional de saúde extra a R$ 29,90. Sem pacote de volume.
 */
export const PLG = {
  tetoAtendimentosGratis: 50,
  avisoAPartirDe: 0.8,
  carenciaHoras: 72,
  usuariosGratis: 2,
  profissionaisSaudeInclusosPago: 3,
  propostaMensal: 119.9,
  propostaAnualPorMes: 99.9,
  propostaProfissionalExtra: 29.9,
} as const;

export const MARCA_PUBLICA = "Atendimento organizado pelo facin.app";

export const MSG_PAUSA_CRIACAO =
  "A carência acabou. Novos atendimentos estão pausados até o próximo mês ou até a ativação manual do plano pago. Quem já está marcado, a fila, o prontuário e o caixa continuam.";
