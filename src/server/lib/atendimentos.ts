/**
 * Atendimentos — fila do dia, máquina de status, caixa e conflito de horário.
 *
 * Status: agendado -> aguardando -> em_atendimento -> concluido
 *          agendado/aguardando -> faltou | cancelado
 * Encaixe (walk-in) entra em aguardando com senha do dia.
 * Concluir exige forma de pagamento (caixa do atendimento).
 */
import { get, query, run } from "../db.ts";
import { formatBRL } from "../../shared/format.ts";

export interface AtendimentoRow {
  id: number;
  identifier: string;
  paciente_id: number;
  tipo_id: number;
  profissional_id: number;
  scheduled_date: string;
  start_time: string;
  end_time: string;
  status: string;
  origem: string;
  is_encaixe: number;
  senha: string;
  observacoes: string;
  termo_aceito: number;
  total: number;
  forma_pagamento: string;
  sinal_valor: number;
  sinal_status: string;
  cancellation_reason: string;
  paciente_name: string;
  paciente_phone: string;
  paciente_mrn: string;
  paciente_alergias: string;
  tipo_name: string;
  profissional_name: string;
}

export const ATENDIMENTO_STATUSES = [
  "agendado", "aguardando", "em_atendimento", "concluido", "faltou", "cancelado",
] as const;

export type AtendimentoStatus = (typeof ATENDIMENTO_STATUSES)[number];

export const STATUS_LABELS: Record<AtendimentoStatus, string> = {
  agendado: "Agendado",
  aguardando: "Aguardando",
  em_atendimento: "Em atendimento",
  concluido: "Concluído",
  faltou: "Faltou",
  cancelado: "Cancelado",
};

export function statusLabel(status: string): string {
  return STATUS_LABELS[status as AtendimentoStatus] ?? status;
}

/** Transições permitidas de status. */
export const ALLOWED_TRANSITIONS: Record<AtendimentoStatus, AtendimentoStatus[]> = {
  agendado: ["aguardando", "faltou", "cancelado"],
  aguardando: ["em_atendimento", "faltou", "cancelado"],
  em_atendimento: ["concluido", "cancelado"],
  concluido: [],
  faltou: [],
  cancelado: [],
};

export function canTransition(from: string, to: string): boolean {
  const allowed = ALLOWED_TRANSITIONS[from as AtendimentoStatus];
  return allowed ? (allowed as string[]).includes(to) : false;
}

/** Status que ocupam o horário do profissional (anti-duplicidade). */
export const STATUS_OCUPAM_HORARIO: AtendimentoStatus[] = [
  "agendado", "aguardando", "em_atendimento",
];

const ATENDIMENTO_SELECT = `
  SELECT a.*,
         p.name as paciente_name, p.phone as paciente_phone, p.mrn as paciente_mrn,
         COALESCE(p.alergias, '') as paciente_alergias,
         t.name as tipo_name, pr.name as profissional_name
  FROM atendimentos a
  LEFT JOIN pacientes p ON p.id = a.paciente_id AND p.tenant_id = a.tenant_id
  LEFT JOIN tipos_atendimento t ON t.id = a.tipo_id AND t.tenant_id = a.tenant_id
  LEFT JOIN profissionais pr ON pr.id = a.profissional_id AND pr.tenant_id = a.tenant_id
`;

export async function getAtendimento(tenant: string, id: number): Promise<AtendimentoRow | null> {
  const row = await get<AtendimentoRow>(
    `${ATENDIMENTO_SELECT} WHERE a.id = ? AND a.tenant_id = ?`,
    [id, tenant],
  );
  return row ?? null;
}

export async function getAtendimentoByIdentifier(tenant: string, identifier: string): Promise<AtendimentoRow | null> {
  const row = await get<AtendimentoRow>(
    `${ATENDIMENTO_SELECT} WHERE a.identifier = ? AND a.tenant_id = ?`,
    [identifier, tenant],
  );
  return row ?? null;
}

export async function listAtendimentosForDate(tenant: string, dateISO: string): Promise<AtendimentoRow[]> {
  return query<AtendimentoRow>(
    `${ATENDIMENTO_SELECT} WHERE a.tenant_id = ? AND a.scheduled_date = ?
     ORDER BY a.profissional_id, CASE a.status
       WHEN 'em_atendimento' THEN 0
       WHEN 'aguardando' THEN 1
       WHEN 'agendado' THEN 2
       ELSE 3 END, a.start_time, a.senha, a.id`,
    [tenant, dateISO],
  );
}

export async function listAtendimentosForPaciente(tenant: string, pacienteId: number): Promise<AtendimentoRow[]> {
  return query<AtendimentoRow>(
    `${ATENDIMENTO_SELECT} WHERE a.tenant_id = ? AND a.paciente_id = ?
     ORDER BY a.scheduled_date DESC, a.start_time DESC`,
    [tenant, pacienteId],
  );
}

/** Fila do dia agrupada por profissional (ordem da fila). */
export async function filaDoDia(tenant: string, dateISO: string): Promise<{
  date: string;
  por_profissional: Array<{
    profissional_id: number;
    profissional_name: string;
    fila: AtendimentoRow[];
  }>;
  todos: AtendimentoRow[];
}> {
  const todos = await listAtendimentosForDate(tenant, dateISO);
  const map = new Map<number, { profissional_name: string; fila: AtendimentoRow[] }>();
  for (const row of todos) {
    if (!["agendado", "aguardando", "em_atendimento"].includes(row.status)) continue;
    const entry = map.get(row.profissional_id) ?? {
      profissional_name: row.profissional_name,
      fila: [],
    };
    entry.fila.push(row);
    map.set(row.profissional_id, entry);
  }
  return {
    date: dateISO,
    por_profissional: [...map.entries()].map(([id, v]) => ({
      profissional_id: id,
      profissional_name: v.profissional_name,
      fila: v.fila,
    })),
    todos,
  };
}

/**
 * Há conflito de horário para o profissional? Encaixes podem sobrepor.
 * Compara sobreposição de [start, end) no mesmo dia.
 */
/**
 * Condição SQL "o horário continua livre", para gravar e conferir numa
 * instrução só (INSERT ... SELECT ... WHERE / UPDATE ... WHERE). Mesma regra
 * de `findConflict`: sobreposição com atendimento ativo do profissional,
 * fora encaixe. Parâmetros na ordem de `semConflitoParams`.
 */
export const SEM_CONFLITO_SQL = `NOT EXISTS (
  SELECT 1 FROM atendimentos x
  WHERE x.tenant_id = ? AND x.profissional_id = ? AND x.scheduled_date = ?
    AND x.is_encaixe = 0 AND x.status IN ('agendado', 'aguardando', 'em_atendimento')
    AND x.id != ? AND ? < x.end_time AND ? > x.start_time)`;

export function semConflitoParams(
  tenant: string, profissionalId: number, dateISO: string, startTime: string, endTime: string, excludeId = 0,
): unknown[] {
  return [tenant, profissionalId, dateISO, excludeId, startTime, endTime];
}

export async function findConflict(opts: {
  tenant: string;
  profissionalId: number;
  dateISO: string;
  startTime: string;
  endTime: string;
  excludeId?: number;
}): Promise<AtendimentoRow | null> {
  const rows = await query<AtendimentoRow>(
    `${ATENDIMENTO_SELECT}
     WHERE a.tenant_id = ? AND a.profissional_id = ? AND a.scheduled_date = ?
       AND a.is_encaixe = 0
       AND a.status IN ('agendado', 'aguardando', 'em_atendimento')
       ${opts.excludeId ? "AND a.id != ?" : ""}
     ORDER BY a.start_time`,
    opts.excludeId
      ? [opts.tenant, opts.profissionalId, opts.dateISO, opts.excludeId]
      : [opts.tenant, opts.profissionalId, opts.dateISO],
  );
  for (const row of rows) {
    if (opts.startTime < row.end_time && opts.endTime > row.start_time) {
      return row;
    }
  }
  return null;
}

export interface CaixaRow {
  date: string;
  total: number;
  por_forma: Record<string, number>;
  por_profissional: Array<{
    profissional_id: number;
    profissional_name: string;
    recebido: number;
    atendimentos: number;
  }>;
  atendimentos: number;
  sinais: number;
}

/** Caixa do dia: faturamentos pagos no dia + sinais confirmados. */
export async function caixaDoDia(tenant: string, dateISO: string): Promise<CaixaRow> {
  const pagos = await query<{
    valor: number; forma: string; profissional_id: number; profissional_name: string;
  }>(
    `SELECT fp.valor, fp.forma, a.profissional_id, COALESCE(pr.name, '') as profissional_name
     FROM faturamento_pagamentos fp
     JOIN faturamentos f ON f.id = fp.faturamento_id AND f.tenant_id = fp.tenant_id
     JOIN atendimentos a ON a.id = f.atendimento_id AND a.tenant_id = f.tenant_id
     LEFT JOIN profissionais pr ON pr.id = a.profissional_id AND pr.tenant_id = a.tenant_id
     WHERE fp.tenant_id = ? AND substr(fp.recebido_em, 1, 10) = ? AND f.anulado = 0`,
    [tenant, dateISO],
  );
  const concluidos = await query<{
    total: number; forma_pagamento: string; profissional_id: number; profissional_name: string;
  }>(
    `SELECT a.total, a.forma_pagamento, a.profissional_id, COALESCE(pr.name, '') as profissional_name
     FROM atendimentos a LEFT JOIN profissionais pr ON pr.id = a.profissional_id AND pr.tenant_id = a.tenant_id
     WHERE a.tenant_id = ? AND a.scheduled_date = ? AND a.status = 'concluido'
       AND a.forma_pagamento != ''`,
    [tenant, dateISO],
  );
  const sinais = await query<{ valor: number }>(
    `SELECT sinal_valor as valor FROM atendimentos
     WHERE tenant_id = ? AND scheduled_date = ? AND sinal_status = 'confirmado'`,
    [tenant, dateISO],
  );

  const porForma: Record<string, number> = {};
  const profMap = new Map<number, { profissional_name: string; recebido: number; atendimentos: number }>();
  let total = 0;

  if (pagos.length > 0) {
    for (const row of pagos) {
      const forma = row.forma || "não informado";
      porForma[forma] = (porForma[forma] ?? 0) + row.valor;
      total += row.valor;
      const entry = profMap.get(row.profissional_id) ?? {
        profissional_name: row.profissional_name, recebido: 0, atendimentos: 0,
      };
      entry.recebido += row.valor;
      entry.atendimentos += 1;
      profMap.set(row.profissional_id, entry);
    }
  } else {
    for (const row of concluidos) {
      const forma = row.forma_pagamento || "não informado";
      porForma[forma] = (porForma[forma] ?? 0) + row.total;
      total += row.total;
      const entry = profMap.get(row.profissional_id) ?? {
        profissional_name: row.profissional_name, recebido: 0, atendimentos: 0,
      };
      entry.recebido += row.total;
      entry.atendimentos += 1;
      profMap.set(row.profissional_id, entry);
    }
  }

  let sinaisTotal = 0;
  for (const row of sinais) sinaisTotal += row.valor;

  return {
    date: dateISO,
    total: Math.round(total * 100) / 100,
    por_forma: Object.fromEntries(
      Object.entries(porForma).map(([k, v]) => [k, Math.round(v * 100) / 100]),
    ),
    por_profissional: [...profMap.entries()].map(([id, v]) => ({
      profissional_id: id,
      profissional_name: v.profissional_name,
      recebido: Math.round(v.recebido * 100) / 100,
      atendimentos: v.atendimentos,
    })),
    atendimentos: concluidos.length,
    sinais: Math.round(sinaisTotal * 100) / 100,
  };
}

export async function resumoDoDia(tenant: string, dateISO: string): Promise<{
  date: string;
  total: number;
  por_status: Record<string, number>;
  receita: number;
  fila: AtendimentoRow[];
}> {
  const rows = await listAtendimentosForDate(tenant, dateISO);
  const porStatus: Record<string, number> = {};
  for (const row of rows) {
    porStatus[row.status] = (porStatus[row.status] ?? 0) + 1;
  }
  const caixa = await caixaDoDia(tenant, dateISO);
  return {
    date: dateISO,
    total: rows.length,
    por_status: porStatus,
    receita: caixa.total,
    fila: rows.filter((r) =>
      r.status === "agendado" || r.status === "aguardando" || r.status === "em_atendimento"
    ),
  };
}

export function caixaResumoTexto(caixa: CaixaRow): string {
  const formas = Object.entries(caixa.por_forma)
    .map(([forma, valor]) => `${forma}: ${formatBRL(valor)}`)
    .join(", ");
  return `Caixa de ${caixa.date}: ${formatBRL(caixa.total)} (${caixa.atendimentos} atendimentos). ${formas}`;
}

export async function transitionAtendimento(
  tenant: string,
  id: number,
  to: string,
  opts: { forma_pagamento?: string; cancellation_reason?: string } = {},
): Promise<{ ok: boolean; error?: string; atendimento?: AtendimentoRow }> {
  const atual = await getAtendimento(tenant, id);
  if (!atual) return { ok: false, error: "Atendimento não encontrado." };
  if (!canTransition(atual.status, to)) {
    return { ok: false, error: `Não dá para mudar de ${statusLabel(atual.status)} para ${statusLabel(to)}.` };
  }
  if (to === "concluido" && !opts.forma_pagamento) {
    return { ok: false, error: "Escolha a forma de pagamento para concluir." };
  }
  if (to === "cancelado" && !opts.cancellation_reason && !atual.cancellation_reason) {
    return { ok: false, error: "Informe o motivo do cancelamento." };
  }
  await run(
    `UPDATE atendimentos SET status = ?, forma_pagamento = CASE WHEN ? != '' THEN ? ELSE forma_pagamento END,
       cancellation_reason = CASE WHEN ? != '' THEN ? ELSE cancellation_reason END,
       updated_at = datetime('now')
     WHERE id = ? AND tenant_id = ?`,
    [
      to,
      opts.forma_pagamento ?? "", opts.forma_pagamento ?? "",
      opts.cancellation_reason ?? "", opts.cancellation_reason ?? "",
      id, tenant,
    ],
  );
  if (to === "concluido" && atual.status !== "concluido") {
    const { registrarConclusao } = await import("./plg.ts");
    await registrarConclusao(tenant, id);
  }
  const updated = await getAtendimento(tenant, id);
  return { ok: true, atendimento: updated ?? undefined };
}
