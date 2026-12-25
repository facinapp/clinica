/**
 * Prontuário — visitas clínicas ligadas a um atendimento.
 *
 * Um atendimento gera no máximo uma visita. Registrar a visita conclui
 * o atendimento (status -> concluido) quando ele está em atendimento
 * ou aguardando. Linha do tempo do paciente: visitas, pagamentos e faltas.
 */
import { get, query, run } from "../db.ts";
import { getAtendimento } from "./atendimentos.ts";
import { criarFaturamentoDoAtendimento } from "./faturamento.ts";

export interface VisitaInput {
  queixa?: string;
  pressao?: string;
  temperatura?: number | null;
  frequencia_cardiaca?: number | null;
  peso_kg?: number | null;
  diagnostico?: string;
  receita?: string;
  retorno_em?: string;
  forma_pagamento?: string;
}

export interface VisitaRow {
  id: number;
  atendimento_id: number;
  paciente_id: number;
  profissional_id: number;
  visit_date: string;
  queixa: string;
  pressao: string;
  temperatura: number | null;
  frequencia_cardiaca: number | null;
  peso_kg: number | null;
  diagnostico: string;
  receita: string;
  retorno_em: string;
  profissional_name?: string;
}

const VISIT_ALLOWED = ["aguardando", "em_atendimento", "concluido"];

export async function registrarVisita(
  tenant: string,
  atendimentoId: number,
  input: VisitaInput,
): Promise<{ ok: boolean; error?: string; visita?: VisitaRow }> {
  const atd = await getAtendimento(tenant, atendimentoId);
  if (!atd) return { ok: false, error: "Atendimento não encontrado." };
  if (!VISIT_ALLOWED.includes(atd.status)) {
    return { ok: false, error: "Faça o check-in antes de registrar a visita." };
  }
  const existing = await get<{ id: number }>(
    "SELECT id FROM visitas WHERE tenant_id = ? AND atendimento_id = ?",
    [tenant, atendimentoId],
  );
  if (existing) return { ok: false, error: "Este atendimento já tem visita registrada." };

  if (atd.status !== "concluido") {
    const forma = (input.forma_pagamento ?? "").trim();
    if (!forma) return { ok: false, error: "Escolha a forma de pagamento para concluir." };
  }

  const visitDate = new Date().toISOString().slice(0, 10);
  const res = await run(
    `INSERT INTO visitas (
       tenant_id, atendimento_id, paciente_id, profissional_id, visit_date,
       queixa, pressao, temperatura, frequencia_cardiaca, peso_kg,
       diagnostico, receita, retorno_em
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      tenant, atendimentoId, atd.paciente_id, atd.profissional_id, visitDate,
      (input.queixa ?? "").trim(),
      (input.pressao ?? "").trim(),
      input.temperatura ?? null,
      input.frequencia_cardiaca ?? null,
      input.peso_kg ?? null,
      (input.diagnostico ?? "").trim(),
      (input.receita ?? "").trim(),
      (input.retorno_em ?? "").trim(),
    ],
  );

  if (atd.status !== "concluido") {
    const forma = (input.forma_pagamento ?? "").trim();
    await run(
      `UPDATE atendimentos SET status = 'concluido', forma_pagamento = ?,
         updated_at = datetime('now') WHERE id = ? AND tenant_id = ?`,
      [forma, atendimentoId, tenant],
    );
    await criarFaturamentoDoAtendimento(tenant, atendimentoId, forma);
    const { registrarConclusao } = await import("./plg.ts");
    await registrarConclusao(tenant, atendimentoId);
  }

  const visita = await getVisita(tenant, Number(res.lastInsertRowid));
  return { ok: true, visita: visita ?? undefined };
}

export async function getVisita(tenant: string, id: number): Promise<VisitaRow | null> {
  return get<VisitaRow>(
    `SELECT v.*, pr.name as profissional_name
     FROM visitas v LEFT JOIN profissionais pr ON pr.id = v.profissional_id AND pr.tenant_id = v.tenant_id
     WHERE v.id = ? AND v.tenant_id = ?`,
    [id, tenant],
  );
}

export async function listVisitasPaciente(tenant: string, pacienteId: number): Promise<VisitaRow[]> {
  return query<VisitaRow>(
    `SELECT v.*, pr.name as profissional_name
     FROM visitas v LEFT JOIN profissionais pr ON pr.id = v.profissional_id AND pr.tenant_id = v.tenant_id
     WHERE v.tenant_id = ? AND v.paciente_id = ?
     ORDER BY v.visit_date DESC, v.id DESC`,
    [tenant, pacienteId],
  );
}

export type TimelineItem =
  | { tipo: "visita"; data: string; visita: VisitaRow }
  | { tipo: "pagamento"; data: string; valor: number; forma: string; faturamento_numero: string }
  | { tipo: "falta"; data: string; identifier: string };

/** Linha do tempo do paciente: visitas, pagamentos e faltas por data. */
export async function linhaDoTempo(tenant: string, pacienteId: number): Promise<TimelineItem[]> {
  const items: TimelineItem[] = [];
  const visitas = await listVisitasPaciente(tenant, pacienteId);
  for (const v of visitas) {
    items.push({ tipo: "visita", data: v.visit_date, visita: v });
  }
  const pagamentos = await query<{
    valor: number; forma: string; recebido_em: string; numero: string;
  }>(
    `SELECT fp.valor, fp.forma, substr(fp.recebido_em, 1, 10) as recebido_em, f.numero
     FROM faturamento_pagamentos fp
     JOIN faturamentos f ON f.id = fp.faturamento_id AND f.tenant_id = fp.tenant_id
     WHERE fp.tenant_id = ? AND f.paciente_id = ? AND f.anulado = 0
     ORDER BY fp.recebido_em DESC`,
    [tenant, pacienteId],
  );
  for (const p of pagamentos) {
    items.push({
      tipo: "pagamento",
      data: p.recebido_em,
      valor: p.valor,
      forma: p.forma,
      faturamento_numero: p.numero,
    });
  }
  const faltas = await query<{ scheduled_date: string; identifier: string }>(
    `SELECT scheduled_date, identifier FROM atendimentos
     WHERE tenant_id = ? AND paciente_id = ? AND status = 'faltou'
     ORDER BY scheduled_date DESC`,
    [tenant, pacienteId],
  );
  for (const f of faltas) {
    items.push({ tipo: "falta", data: f.scheduled_date, identifier: f.identifier });
  }
  items.sort((a, b) => (a.data < b.data ? 1 : a.data > b.data ? -1 : 0));
  return items;
}
