/**
 * Criação de atendimento — agendamento público e encaixe com senha.
 *
 * Valida: nome, telefone com DDD, tipo, profissional, data e hora, termo.
 * Resolve o paciente pelo telefone (cria com MRN quando não existe).
 * Protege contra horário duplicado para o mesmo profissional (exceto encaixe).
 * Sinal via Pix conforme configurações, na chave Pix da própria clínica
 * (sem chave, sinal_status=isento). FACIN_PIX_* do Worker só vale para o
 * tenant piloto.
 *
 * Consentimento (LGPD art. 11): o atendimento só é criado com o aceite
 * marcado pelo paciente (`termoAceito`), na agenda pública ou no painel (o
 * painel pergunta, não presume). A data e a hora do aceite ficam no
 * atendimento (`termo_aceito_em`) e no paciente (`consentimento_em`). Na
 * agenda pública, o paciente só ganha `consentimento_em` quando é criado
 * ali; um paciente já cadastrado não tem o aceite gravado por terceiro.
 */
import { get, run } from "../db.ts";
import { digitsOnly, isValidDateBR, isValidTimeBR, isValidPhoneBR, minutesToTime } from "../../shared/format.ts";
import { nextAtendimentoIdentifier, nextPatientMrn, nextSenhaDoDia } from "./identifiers.ts";
import { getSettings, horarioDoDia, isFolga, pixDaLoja, nomeDaLoja, type Settings } from "./settings.ts";
import { findConflict, SEM_CONFLITO_SQL, semConflitoParams } from "./atendimentos.ts";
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
  if (input.termoAceito !== true) {
    return { ok: false, error: "É preciso marcar o aceite do termo e do uso dos dados de saúde pela clínica." };
  }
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

  const origemConsentimento = input.origem === "agendamento_publico" || !input.origem ? "agendamento_publico" : "painel";
  let paciente = await get<{ id: number; name: string }>(
    "SELECT id, name FROM pacientes WHERE tenant_id = ? AND phone = ? AND excluido_em = ''",
    [tenant, telefone],
  );
  if (!paciente) {
    const mrn = await nextPatientMrn(tenant);
    const res = await run(
      `INSERT INTO pacientes (tenant_id, mrn, name, email, phone, consentimento_em, consentimento_origem)
       VALUES (?, ?, ?, ?, ?, datetime('now'), ?)`,
      [tenant, mrn, nome, (input.email ?? "").trim(), telefone, origemConsentimento],
    );
    paciente = { id: Number(res.lastInsertRowid), name: nome };
  } else {
    // Só o painel corrige o nome de um paciente já cadastrado. Pela agenda
    // pública, quem digita o telefone de outra pessoa não troca o nome dela
    // (nem fica sabendo que o telefone já tem cadastro).
    if (origemConsentimento === "painel") {
      if (paciente.name !== nome) {
        await run("UPDATE pacientes SET name = ? WHERE id = ? AND tenant_id = ?", [nome, paciente.id, tenant]);
      }
      await run(
        "UPDATE pacientes SET consentimento_em = datetime('now'), consentimento_origem = 'painel' WHERE id = ? AND tenant_id = ?",
        [paciente.id, tenant],
      );
    }
    // Pela agenda pública o consentimento do paciente JÁ cadastrado não
    // muda: quem marcou pode não ser o titular (só sabia o telefone), e um
    // registro de aceite falso pesa contra a clínica (LGPD art. 8º §2º). O
    // aceite de quem agendou fica só no atendimento (`termo_aceito_em`); o
    // painel registra o do paciente quando ele confirmar.
  }

  const total = tipo.price;
  const sinalValor = calcularSinal(settings.sinal_tipo, settings.sinal_valor, total);
  const pix = sinalValor > 0 ? pixDaLoja(settings, tenant, env, nomeDaLoja(tenant, settings, env)) : null;
  let sinalPix = "";
  let pixPayload = "";
  if (pix) {
    pixPayload = buildPixPayload({ chave: pix.chave, nome: pix.nome, cidade: pix.cidade, valor: sinalValor });
    sinalPix = pixPayload;
  }
  const sinalStatus = sinalValor <= 0 ? "isento" : pixPayload ? "pendente" : "isento";

  const identifier = await nextAtendimentoIdentifier();
  const senha = isEncaixe ? await nextSenhaDoDia(tenant, input.data) : "";
  const status = isEncaixe ? "aguardando" : "agendado";

  // Fora o encaixe, grava só se o horário continua livre, na mesma instrução
  // (dois pedidos juntos no mesmo horário: um entra, o outro recebe 409).
  const res = await run(
    `INSERT INTO atendimentos (
       tenant_id, identifier, paciente_id, tipo_id, profissional_id,
       scheduled_date, start_time, end_time, status, origem, is_encaixe, senha,
       observacoes, termo_aceito, termo_aceito_em, total, sinal_valor, sinal_status, sinal_pix
     ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, datetime('now'), ?, ?, ?, ?
     WHERE ${isEncaixe ? "1" : SEM_CONFLITO_SQL}`,
    [
      tenant, identifier, paciente.id, tipo.id, profissional.id,
      input.data, input.hora, fimHora, status,
      input.origem ?? (isEncaixe ? "encaixe" : "agendamento_publico"),
      isEncaixe ? 1 : 0, senha,
      (input.observacoes ?? "").trim(), total, sinalValor, sinalStatus, sinalPix,
      ...(isEncaixe ? [] : semConflitoParams(tenant, profissional.id, input.data, input.hora, fimHora)),
    ],
  );
  if (!res.changes) return { ok: false, error: "Este profissional já tem atendimento neste horário." };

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
