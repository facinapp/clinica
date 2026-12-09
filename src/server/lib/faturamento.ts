/**
 * Faturamento do atendimento — itens, pagamentos parciais/totais e anulação.
 *
 * Status derivados: em_aberto (pago=0), parcial, pago (saldo=0).
 * Só o dono anula, com motivo. Diária de observação entra como item.
 */
import { get, query, run } from "../db.ts";
import { nextFaturamentoNumero } from "./identifiers.ts";
import { getAtendimento } from "./atendimentos.ts";

function money(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export type FaturamentoStatus = "em_aberto" | "parcial" | "pago";

export function statusFromTotais(total: number, pago: number): FaturamentoStatus {
  if (pago <= 0) return "em_aberto";
  if (pago + 0.001 < total) return "parcial";
  return "pago";
}

export interface FaturamentoRow {
  id: number;
  numero: string;
  atendimento_id: number;
  paciente_id: number;
  total: number;
  pago: number;
  saldo: number;
  status: string;
  anulado: number;
  motivo_anulacao: string;
}

export async function getFaturamento(tenant: string, id: number): Promise<FaturamentoRow | null> {
  return get<FaturamentoRow>(
    "SELECT * FROM faturamentos WHERE id = ? AND tenant_id = ?",
    [id, tenant],
  );
}

export async function getFaturamentoByAtendimento(
  tenant: string, atendimentoId: number,
): Promise<FaturamentoRow | null> {
  return get<FaturamentoRow>(
    "SELECT * FROM faturamentos WHERE tenant_id = ? AND atendimento_id = ? AND anulado = 0 ORDER BY id DESC",
    [tenant, atendimentoId],
  );
}

export async function listItens(tenant: string, faturamentoId: number) {
  return query(
    "SELECT * FROM faturamento_itens WHERE tenant_id = ? AND faturamento_id = ? ORDER BY id",
    [tenant, faturamentoId],
  );
}

export async function listPagamentos(tenant: string, faturamentoId: number) {
  return query(
    "SELECT * FROM faturamento_pagamentos WHERE tenant_id = ? AND faturamento_id = ? ORDER BY id",
    [tenant, faturamentoId],
  );
}

/** Cria o faturamento a partir do atendimento (item = tipo de atendimento). */
export async function criarFaturamentoDoAtendimento(
  tenant: string,
  atendimentoId: number,
  formaPagamento: string,
  extras: Array<{ descricao: string; quantidade: number; unitario: number }> = [],
): Promise<{ ok: boolean; error?: string; faturamento?: FaturamentoRow }> {
  const existing = await getFaturamentoByAtendimento(tenant, atendimentoId);
  if (existing) return { ok: true, faturamento: existing };

  const atd = await getAtendimento(tenant, atendimentoId);
  if (!atd) return { ok: false, error: "Atendimento não encontrado." };

  const numero = await nextFaturamentoNumero(tenant);
  const itens = [
    { descricao: atd.tipo_name || "Atendimento", quantidade: 1, unitario: atd.total },
    ...extras,
  ];
  let total = 0;
  for (const i of itens) total += money(i.quantidade * i.unitario);
  total = money(total);

  const pago = formaPagamento ? total : 0;
  const saldo = money(total - pago);
  const status = statusFromTotais(total, pago);

  const res = await run(
    `INSERT INTO faturamentos (
       tenant_id, numero, atendimento_id, paciente_id, total, pago, saldo, status
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [tenant, numero, atendimentoId, atd.paciente_id, total, pago, saldo, status],
  );
  const fatId = Number(res.lastInsertRowid);
  for (const i of itens) {
    await run(
      `INSERT INTO faturamento_itens (tenant_id, faturamento_id, descricao, quantidade, unitario, total)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [tenant, fatId, i.descricao, i.quantidade, i.unitario, money(i.quantidade * i.unitario)],
    );
  }
  if (pago > 0 && formaPagamento) {
    await run(
      `INSERT INTO faturamento_pagamentos (tenant_id, faturamento_id, valor, forma, recebido_em)
       VALUES (?, ?, ?, ?, datetime('now'))`,
      [tenant, fatId, pago, formaPagamento],
    );
  }
  const fat = await getFaturamento(tenant, fatId);
  return { ok: true, faturamento: fat ?? undefined };
}

/** Lança um item no faturamento (ex.: diária de observação). */
export async function adicionarItem(
  tenant: string,
  faturamentoId: number,
  descricao: string,
  quantidade: number,
  unitario: number,
): Promise<{ ok: boolean; error?: string }> {
  const fat = await getFaturamento(tenant, faturamentoId);
  if (!fat) return { ok: false, error: "Faturamento não encontrado." };
  if (fat.anulado) return { ok: false, error: "Este faturamento foi anulado." };
  if (fat.pago > 0) {
    return { ok: false, error: "Não dá para mudar itens depois de um pagamento. Anule e crie outro." };
  }
  const totalItem = money(quantidade * unitario);
  await run(
    `INSERT INTO faturamento_itens (tenant_id, faturamento_id, descricao, quantidade, unitario, total)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [tenant, faturamentoId, descricao, quantidade, unitario, totalItem],
  );
  const novoTotal = money(fat.total + totalItem);
  const saldo = money(novoTotal - fat.pago);
  await run(
    `UPDATE faturamentos SET total = ?, saldo = ?, status = ?, updated_at = datetime('now')
     WHERE id = ? AND tenant_id = ?`,
    [novoTotal, saldo, statusFromTotais(novoTotal, fat.pago), faturamentoId, tenant],
  );
  return { ok: true };
}

/** Registra pagamento parcial ou total. */
export async function registrarPagamento(
  tenant: string,
  faturamentoId: number,
  valor: number,
  forma: string,
): Promise<{ ok: boolean; error?: string; faturamento?: FaturamentoRow }> {
  const fat = await getFaturamento(tenant, faturamentoId);
  if (!fat) return { ok: false, error: "Faturamento não encontrado." };
  if (fat.anulado) return { ok: false, error: "Este faturamento foi anulado." };
  if (!forma.trim()) return { ok: false, error: "Informe a forma de pagamento." };
  const v = money(valor);
  if (v <= 0) return { ok: false, error: "Valor inválido." };
  if (v > fat.saldo + 0.001) return { ok: false, error: "Valor maior que o saldo." };

  await run(
    `INSERT INTO faturamento_pagamentos (tenant_id, faturamento_id, valor, forma, recebido_em)
     VALUES (?, ?, ?, ?, datetime('now'))`,
    [tenant, faturamentoId, v, forma.trim()],
  );
  const pago = money(fat.pago + v);
  const saldo = money(fat.total - pago);
  const status = statusFromTotais(fat.total, pago);
  await run(
    `UPDATE faturamentos SET pago = ?, saldo = ?, status = ?, updated_at = datetime('now')
     WHERE id = ? AND tenant_id = ?`,
    [pago, saldo, status, faturamentoId, tenant],
  );
  if (status === "pago") {
    await run(
      `UPDATE atendimentos SET forma_pagamento = ?, updated_at = datetime('now')
       WHERE id = ? AND tenant_id = ? AND (forma_pagamento IS NULL OR forma_pagamento = '')`,
      [forma.trim(), fat.atendimento_id, tenant],
    );
  }
  const updated = await getFaturamento(tenant, faturamentoId);
  return { ok: true, faturamento: updated ?? undefined };
}

/** Anula o faturamento (só dono), com motivo. */
export async function anularFaturamento(
  tenant: string,
  faturamentoId: number,
  motivo: string,
): Promise<{ ok: boolean; error?: string }> {
  const fat = await getFaturamento(tenant, faturamentoId);
  if (!fat) return { ok: false, error: "Faturamento não encontrado." };
  if (fat.anulado) return { ok: false, error: "Já está anulado." };
  if (!motivo.trim()) return { ok: false, error: "Informe o motivo da anulação." };
  await run(
    `UPDATE faturamentos SET anulado = 1, motivo_anulacao = ?, status = 'em_aberto',
       updated_at = datetime('now') WHERE id = ? AND tenant_id = ?`,
    [motivo.trim(), faturamentoId, tenant],
  );
  return { ok: true };
}
