/**
 * Internação leve (observação) — leitos, admissão a partir de um
 * atendimento e alta com resumo. A diária entra no faturamento.
 */
import { get, query, run } from "../db.ts";
import { getAtendimento } from "./atendimentos.ts";
import {
  adicionarItem,
  criarFaturamentoDoAtendimento,
  getFaturamentoByAtendimento,
} from "./faturamento.ts";

export interface LeitoRow {
  id: number;
  codigo: string;
  nome: string;
  status: string;
}

export interface InternacaoRow {
  id: number;
  leito_id: number;
  paciente_id: number;
  atendimento_id: number;
  admitido_em: string;
  alta_em: string;
  resumo_alta: string;
  diaria_valor: number;
  status: string;
  leito_codigo?: string;
  paciente_name?: string;
}

export async function listLeitos(tenant: string): Promise<LeitoRow[]> {
  return query<LeitoRow>(
    "SELECT * FROM leitos WHERE tenant_id = ? ORDER BY codigo",
    [tenant],
  );
}

export async function listInternacoesAtivas(tenant: string): Promise<InternacaoRow[]> {
  return query<InternacaoRow>(
    `SELECT i.*, l.codigo as leito_codigo, p.name as paciente_name
     FROM internacoes i
     JOIN leitos l ON l.id = i.leito_id AND l.tenant_id = i.tenant_id
     JOIN pacientes p ON p.id = i.paciente_id AND p.tenant_id = i.tenant_id
     WHERE i.tenant_id = ? AND i.status = 'ativa'
     ORDER BY i.admitido_em`,
    [tenant],
  );
}

export async function admitir(
  tenant: string,
  opts: { leitoId: number; atendimentoId: number },
): Promise<{ ok: boolean; error?: string; internacao?: InternacaoRow }> {
  const leito = await get<LeitoRow>(
    "SELECT * FROM leitos WHERE id = ? AND tenant_id = ?",
    [opts.leitoId, tenant],
  );
  if (!leito) return { ok: false, error: "Leito não encontrado." };
  if (leito.status !== "livre") return { ok: false, error: "Este leito já está ocupado." };

  const atd = await getAtendimento(tenant, opts.atendimentoId);
  if (!atd) return { ok: false, error: "Atendimento não encontrado." };
  if (!["aguardando", "em_atendimento", "concluido"].includes(atd.status)) {
    return { ok: false, error: "Admissão só a partir de um atendimento em curso ou concluído." };
  }

  const ativa = await get<{ id: number }>(
    "SELECT id FROM internacoes WHERE tenant_id = ? AND paciente_id = ? AND status = 'ativa'",
    [tenant, atd.paciente_id],
  );
  if (ativa) return { ok: false, error: "Este paciente já está em observação." };

  const diaria = await get<{ price: number }>(
    "SELECT price FROM tipos_atendimento WHERE tenant_id = ? AND name = 'Diária de observação'",
    [tenant],
  );
  const diariaValor = diaria?.price ?? 250;
  const agora = new Date().toISOString().replace("T", " ").slice(0, 19);

  const res = await run(
    `INSERT INTO internacoes (
       tenant_id, leito_id, paciente_id, atendimento_id, admitido_em, diaria_valor, status
     ) VALUES (?, ?, ?, ?, ?, ?, 'ativa')`,
    [tenant, opts.leitoId, atd.paciente_id, opts.atendimentoId, agora, diariaValor],
  );
  await run(
    "UPDATE leitos SET status = 'ocupado' WHERE id = ? AND tenant_id = ?",
    [opts.leitoId, tenant],
  );

  // Lança a diária no faturamento do atendimento
  let fat = await getFaturamentoByAtendimento(tenant, opts.atendimentoId);
  if (!fat) {
    const created = await criarFaturamentoDoAtendimento(tenant, opts.atendimentoId, "");
    fat = created.faturamento ?? null;
  }
  if (fat) {
    await adicionarItem(tenant, fat.id, "Diária de observação", 1, diariaValor);
  }

  const internacao = await get<InternacaoRow>(
    `SELECT i.*, l.codigo as leito_codigo, p.name as paciente_name
     FROM internacoes i
     JOIN leitos l ON l.id = i.leito_id AND l.tenant_id = i.tenant_id
     JOIN pacientes p ON p.id = i.paciente_id AND p.tenant_id = i.tenant_id
     WHERE i.id = ? AND i.tenant_id = ?`,
    [Number(res.lastInsertRowid), tenant],
  );
  return { ok: true, internacao: internacao ?? undefined };
}

export async function darAlta(
  tenant: string,
  internacaoId: number,
  resumo: string,
): Promise<{ ok: boolean; error?: string }> {
  const row = await get<InternacaoRow>(
    "SELECT * FROM internacoes WHERE id = ? AND tenant_id = ?",
    [internacaoId, tenant],
  );
  if (!row) return { ok: false, error: "Internação não encontrada." };
  if (row.status !== "ativa") return { ok: false, error: "Esta internação já foi encerrada." };

  const agora = new Date().toISOString().replace("T", " ").slice(0, 19);
  await run(
    `UPDATE internacoes SET status = 'alta', alta_em = ?, resumo_alta = ?,
       updated_at = datetime('now') WHERE id = ? AND tenant_id = ?`,
    [agora, (resumo ?? "").trim(), internacaoId, tenant],
  );
  await run(
    "UPDATE leitos SET status = 'livre' WHERE id = ? AND tenant_id = ?",
    [row.leito_id, tenant],
  );
  return { ok: true };
}
