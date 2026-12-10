export function formatBRL(value: number): string {
  return (Number(value) || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

export function hojeISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function formatPhoneBR(phone: string): string {
  const d = (phone ?? "").replace(/\D/g, "");
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return phone || "";
}

const DIAS = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];

export function rotuloDia(index: number): string {
  return DIAS[index] ?? "";
}

export interface StatusVisual {
  label: string;
  bg: string;
  color: string;
  border?: string;
}

export function statusAtendimento(status: string): StatusVisual {
  switch (status) {
    case "agendado": return { label: "Agendado", bg: "#FBF0D9", color: "#78440A", border: "#D6A146" };
    case "aguardando": return { label: "Aguardando", bg: "#E3F1EA", color: "#0D4F2F" };
    case "em_atendimento": return { label: "Em atendimento", bg: "#E3F1EA", color: "#0D4F2F" };
    case "concluido": return { label: "Concluído", bg: "#E3F1EA", color: "#0D4F2F" };
    case "faltou": return { label: "Faltou", bg: "#FBE6E4", color: "#8B1D1D", border: "#C8524B" };
    case "cancelado": return { label: "Cancelado", bg: "#FBE6E4", color: "#8B1D1D", border: "#C8524B" };
    default: return { label: "Situação", bg: "#E7E2D7", color: "#4A4640" };
  }
}

export function formaPagamento(forma: string): string {
  switch (forma) {
    case "dinheiro": return "Dinheiro";
    case "pix": return "Pix";
    case "cartao": return "Cartão";
    case "credito": return "Cartão de crédito";
    case "debito": return "Cartão de débito";
    default: return forma ? "Outra forma" : "";
  }
}
