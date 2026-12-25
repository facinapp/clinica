/**
 * Criação de atendimento — agendamento público e encaixe com senha.
 *
 * Valida: nome, telefone com DDD, tipo, profissional, data e hora, termo.
 * Resolve o paciente pelo telefone (cria com MRN quando não existe).
 * Protege contra horário duplicado para o mesmo profissional (exceto encaixe).
 * Sinal via Pix conforme configurações (sem chave, sinal_status=isento).
 */
import { get, run } from "../db.ts";
import { digitsOnly, isValidDateBR, isValidTimeBR, isValidPhoneBR, minutesToTime } from "../../shared/format.ts";
import { nextAtendimentoIdentifier, nextPatientMrn, nextSenhaDoDia } from "./identifiers.ts";
import { getSettings, horarioDoDia, isFolga, type Settings } from "./settings.ts";
import { findConflict } from "./atendimentos.ts";
import { calcularSinal } from "./retencao.ts";
import { buildPixPayload } from "../core/pix.ts";

export interface CreateAtendimentoInput {
  tenant: string;
  nome: string;
  telefone: string;
  email?: string;
  tipoId: number;
  profissionalId: number;
  data: string;
  hora: string;
  observacoes?: string;
  termoAceito: boolean;
  origem?: string;
  isEncaixe?: boolean;
}

export interface CreateAtendimentoResult {
  ok: boolean;
  error?: string;
  atendimentoId?: number;
  identifier?: string;
  pacienteId?: number;
  senha?: string;
  total?: number;
  sinalValor?: number;
  sinalPix?: string;
  pixPayload?: string;
  bloqueado?: boolean;
}

interface TipoRow {
  id: number;
  name: string;
  duration: number;
  price: number;
}

interface ProfissionalRow {
  id: number;
  name: string;
}

export function isPastDateTime(dateISO: string, timeHHMM: string, now: Date): boolean {
  const [y, m, d] = dateISO.split("-").map(Number);
  const [hh, mm] = timeHHMM.split(":").map(Number);
  const slot = new Date(y, m - 1, d, hh, mm, 0, 0);
  return slot.getTime() < now.getTime();
}

export async function createAtendimento(
  input: CreateAtendimentoInput,
  env: Record<string, unknown>,
  now: Date = new Date(),
): Promise<CreateAtendimentoResult> {
  const tenant = input.tenant;
  const { podeCriarAtendimento, MSG_PAUSA_CRIACAO } = await import("./plg.ts");
  if (!(await podeCriarAtendimento(tenant, now))) {
    return { ok: false, error: MSG_PAUSA_CRIACAO, bloqueado: true };
  }
  const nome = (input.nome ?? "").trim();
  const telefone = digitsOnly(input.telefone ?? "");
  const isEncaixe = input.isEncaixe === true;

  if (nome.length < 2) return { ok: false, error: "Informe o nome completo." };
  if (!isValidPhoneBR(telefone)) return { ok: false, error: "Informe o telefone com DDD." };
  if (!input.termoAceito) return { ok: false, error: "É preciso aceitar o termo de responsabilidade." };
  if (!Number.isInteger(input.tipoId) || input.tipoId <= 0) return { ok: false, error: "Escolha o tipo de atendimento." };
  if (!Number.isInteger(input.profissionalId) || input.profissionalId <= 0) {
    return { ok: false, error: "Escolha o profissional." };
  }
  if (!isValidDateBR(input.data)) return { ok: false, error: "Data inválida." };
  if (!isValidTimeBR(input.hora)) return { ok: false, error: "Hora inválida." };

  const tipo = await get<TipoRow>(
    "SELECT id, name, duration, price FROM tipos_atendimento WHERE id = ? AND tenant_id = ?",
    [input.tipoId, tenant],
  );
  if (!tipo) return { ok: false, error: "Tipo de atendimento não encontrado." };
  if (tipo.name === "Diária de observação") {
    return { ok: false, error: "Diária de observação só é lançada na internação." };
  }

  const profissional = await get<ProfissionalRow>(
    "SELECT id, name FROM profissionais WHERE id = ? AND tenant_id = ?",
    [input.profissionalId, tenant],
  );
  if (!profissional) return { ok: false, error: "Profissional não encontrado." };

  const settings: Settings = await getSettings(tenant);
  const dia = horarioDoDia(settings, input.data);
  if (!dia) return { ok: false, error: "A clínica não abre neste dia." };
  if (input.hora < dia.inicio || input.hora >= dia.fim) {
    return { ok: false, error: `Horário fora do funcionamento (${dia.inicio} às ${dia.fim}).` };
  }
  const fimHora = minutesToTime(
    Number(input.hora.slice(0, 2)) * 60 + Number(input.hora.slice(3, 5)) + tipo.duration,
  );
  if (fimHora > dia.fim) return { ok: false, error: "O atendimento termina depois do fechamento." };
  if (await isFolga(tenant, profissional.id, input.data)) {
    return { ok: false, error: "O profissional não atende neste dia." };
  }
  if (!isEncaixe && isPastDateTime(input.data, input.hora, now)) {
    return { ok: false, error: "Escolha um horário no futuro." };
  }
  if (!isEncaixe) {
    const antecedenciaMs = settings.antecedencia_minima_min * 60 * 1000;
    const [y, m, d] = input.data.split("-").map(Number);
    const [hh, mm] = input.hora.split(":").map(Number);
    const slot = new Date(y, m - 1, d, hh, mm, 0, 0);
    if (slot.getTime() - now.getTime() < antecedenciaMs) {
      return { ok: false, error: `Agende com pelo menos ${settings.antecedencia_minima_min} min de antecedência.` };
    }
  }

  if (!isEncaixe) {
    const conflict = await findConflict({
      tenant,
      profissionalId: profissional.id,
      dateISO: input.data,
      startTime: input.hora,
      endTime: fimHora,
    });
    if (conflict) {
      return { ok: false, error: "Este profissional já tem atendimento neste horário." };
    }
  }

  let paciente = await get<{ id: number; name: string }>(
    "SELECT id, name FROM pacientes WHERE tenant_id = ? AND phone = ?",
    [tenant, telefone],
  );
  if (!paciente) {
    const mrn = await nextPatientMrn(tenant);
    const res = await run(
      "INSERT INTO pacientes (tenant_id, mrn, name, email, phone) VALUES (?, ?, ?, ?, ?)",
      [tenant, mrn, nome, (input.email ?? "").trim(), telefone],
    );
    paciente = { id: Number(res.lastInsertRowid), name: nome };
  } else if (paciente.name !== nome) {
    await run("UPDATE pacientes SET name = ? WHERE id = ? AND tenant_id = ?", [nome, paciente.id, tenant]);
  }

  const total = tipo.price;
  const sinalValor = calcularSinal(settings.sinal_tipo, settings.sinal_valor, total);
  const pixChave = typeof env.FACIN_PIX_CHAVE === "string" ? env.FACIN_PIX_CHAVE : "";
  const pixNome = typeof env.FACIN_PIX_NOME === "string" ? env.FACIN_PIX_NOME : "";
  const pixCidade = typeof env.FACIN_PIX_CIDADE === "string" ? env.FACIN_PIX_CIDADE : "";
  let sinalPix = "";
  let pixPayload = "";
  if (sinalValor > 0 && pixChave && pixNome && pixCidade) {
    pixPayload = buildPixPayload({ chave: pixChave, nome: pixNome, cidade: pixCidade, valor: sinalValor });
    sinalPix = pixPayload;
  }
  const sinalStatus = sinalValor <= 0 ? "isento" : pixPayload ? "pendente" : "isento";

  const identifier = await nextAtendimentoIdentifier();
  const senha = isEncaixe ? await nextSenhaDoDia(tenant, input.data) : "";
  const status = isEncaixe ? "aguardando" : "agendado";

  const res = await run(
    `INSERT INTO atendimentos (
       tenant_id, identifier, paciente_id, tipo_id, profissional_id,
       scheduled_date, start_time, end_time, status, origem, is_encaixe, senha,
       observacoes, termo_aceito, total, sinal_valor, sinal_status, sinal_pix
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
    [
      tenant, identifier, paciente.id, tipo.id, profissional.id,
      input.data, input.hora, fimHora, status,
      input.origem ?? (isEncaixe ? "encaixe" : "agendamento_publico"),
      isEncaixe ? 1 : 0, senha,
      (input.observacoes ?? "").trim(), total, sinalValor, sinalStatus, sinalPix,
    ],
  );

  return {
    ok: true,
    atendimentoId: Number(res.lastInsertRowid),
    identifier,
    pacienteId: paciente.id,
    senha,
    total,
    sinalValor,
    sinalPix,
    pixPayload,
  };
}

/** Cancela um atendimento (não apaga). */
export async function cancelAtendimento(
  tenant: string,
  atendimentoId: number,
  motivo = "",
): Promise<boolean> {
  const row = await get<{ id: number; status: string }>(
    "SELECT id, status FROM atendimentos WHERE id = ? AND tenant_id = ?",
    [atendimentoId, tenant],
  );
  if (!row || row.status === "concluido" || row.status === "cancelado" || row.status === "faltou") {
    return false;
  }
  await run(
    `UPDATE atendimentos SET status = 'cancelado', cancellation_reason = ?,
       updated_at = datetime('now') WHERE id = ? AND tenant_id = ?`,
    [motivo || "Cancelado", atendimentoId, tenant],
  );
  return true;
}

/** Check-in: agendado -> aguardando (entra na fila do dia). */
export async function checkIn(tenant: string, atendimentoId: number): Promise<{ ok: boolean; error?: string }> {
  const row = await get<{ id: number; status: string }>(
    "SELECT id, status FROM atendimentos WHERE id = ? AND tenant_id = ?",
    [atendimentoId, tenant],
  );
  if (!row) return { ok: false, error: "Atendimento não encontrado." };
  if (row.status !== "agendado") {
    return { ok: false, error: "Só dá para fazer check-in de quem está agendado." };
  }
  await run(
    "UPDATE atendimentos SET status = 'aguardando', updated_at = datetime('now') WHERE id = ? AND tenant_id = ?",
    [atendimentoId, tenant],
  );
  return { ok: true };
}
