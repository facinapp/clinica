export type Rota =
  | { nome: "hoje" }
  | { nome: "atendimentos" }
  | { nome: "atendimento-novo" }
  | { nome: "atendimento"; id: number }
  | { nome: "pacientes" }
  | { nome: "paciente-novo" }
  | { nome: "paciente"; id: number }
  | { nome: "paciente-editar"; id: number }
  | { nome: "prontuario" }
  | { nome: "prontuario-visita"; id: number }
  | { nome: "leitos" }
  | { nome: "caixa" }
  | { nome: "profissionais" }
  | { nome: "profissional-novo" }
  | { nome: "profissional"; id: number }
  | { nome: "tipos" }
  | { nome: "tipo-novo" }
  | { nome: "tipo"; id: number }
  | { nome: "retorno" }
  | { nome: "mensagens" }
  | { nome: "ajustes" }
  | { nome: "plano" }
  | { nome: "relatorios" };

export type Ir = (rota: Rota) => void;

export type Modulo =
  | "hoje"
  | "atendimentos"
  | "pacientes"
  | "prontuario"
  | "leitos"
  | "caixa"
  | "profissionais"
  | "tipos"
  | "retorno"
  | "mensagens"
  | "ajustes"
  | "plano"
  | "relatorios";

export const MODULOS: Array<{ nome: Modulo; label: string }> = [
  { nome: "hoje", label: "Hoje" },
  { nome: "atendimentos", label: "Atendimentos" },
  { nome: "pacientes", label: "Pacientes" },
  { nome: "prontuario", label: "Prontuário" },
  { nome: "leitos", label: "Leitos" },
  { nome: "caixa", label: "Caixa" },
  { nome: "profissionais", label: "Profissionais" },
  { nome: "tipos", label: "Tipos" },
  { nome: "retorno", label: "Hora de voltar" },
  { nome: "mensagens", label: "Mensagens" },
  { nome: "ajustes", label: "Ajustes" },
  { nome: "relatorios", label: "Relatórios" },
  { nome: "plano", label: "Plano" },
];

export function moduloDe(rota: Rota): Modulo {
  switch (rota.nome) {
    case "atendimento":
    case "atendimento-novo":
      return "atendimentos";
    case "paciente":
    case "paciente-novo":
    case "paciente-editar":
      return "pacientes";
    case "prontuario-visita":
      return "prontuario";
    case "profissional":
    case "profissional-novo":
      return "profissionais";
    case "tipo":
    case "tipo-novo":
      return "tipos";
    default:
      return rota.nome;
  }
}
