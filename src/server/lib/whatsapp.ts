/**
 * Mensagens de WhatsApp — só texto pronto + link wa.me.
 *
 * Sem Cloud API, sem templates Meta, sem cron. O app monta a mensagem e
 * abre o wa.me no WhatsApp do celular do dono.
 */
import { digitsOnly, formatISODateBR } from "../../shared/format.ts";

/** Link wa.me com a mensagem já preenchida. */
export function waMeLink(phone: string, message: string): string {
  const digits = digitsOnly(phone);
  const ddi = digits.startsWith("55") ? digits : `55${digits}`;
  return `https://wa.me/${ddi}?text=${encodeURIComponent(message)}`;
}

export interface AtendimentoMessageOpts {
  shopName: string;
  clientName: string;
  tipoName: string;
  profissionalName: string;
  date: string;
  startTime: string;
}

/** Confirmação do agendamento (dono -> paciente). */
export function confirmationMessage(opts: AtendimentoMessageOpts): string {
  const date = formatISODateBR(opts.date);
  return (
    `Oi, ${opts.clientName}! Aqui é da ${opts.shopName}. ` +
    `Seu atendimento de ${opts.tipoName} com ${opts.profissionalName} está marcado para ${date} às ${opts.startTime}. ` +
    `Qualquer coisa, responde aqui.`
  );
}

/** Lembrete do atendimento (dono -> paciente). */
export function reminderMessage(opts: AtendimentoMessageOpts): string {
  const date = formatISODateBR(opts.date);
  return (
    `Oi, ${opts.clientName}! Lembrando do seu atendimento de ${opts.tipoName} com ${opts.profissionalName} ` +
    `amanhã, ${date}, às ${opts.startTime}. Te esperamos na ${opts.shopName}.`
  );
}
