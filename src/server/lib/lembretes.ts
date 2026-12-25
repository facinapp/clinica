/**
 * Fila de WhatsApp MANUAL — padrão de nascimento do facin.
 *
 * NÃO há envio automático: a fila é uma lista de "toques" do dono.
 * Tipos: confirmacao e lembrete. Opt-out respeitado.
 */
import { get, query, run } from "../db.ts";
import { confirmacaoDonoMessage, waMeLink } from "../../shared/mensagens.ts";
import { reminderMessage } from "./whatsapp.ts";

export type TipoFila = "confirmacao" | "lembrete";

export interface FilaItem {
  id: number;
  atendimento_id: number;
  identifier: string;
  paciente_id: number;
  paciente_name: string;
  paciente_phone: string;
  tipo: TipoFila;
  janela_min: number | null;
  mensagem: string;
  enviar_apos: string;
  status: string;
  whatsapp_link: string;
  scheduled_date: string;
  start_time: string;
}

/** "2027-01-15" + "10:00" menos `minutos` -> "2027-01-14T10:00" (hora local). */
export function dueISO(dateISO: string, startTime: string, minutos: number): string {
  const [y, m, d] = dateISO.split("-").map(Number);
  const [hh, mm] = startTime.split(":").map(Number);
  const dt = new Date(y, m - 1, d, hh, mm - minutos, 0, 0);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}T${p(dt.getHours())}:${p(dt.getMinutes())}`;
}

/** "2027-01-15T10:00" (hora local) -> Date. */
export function parseLocalISO(value: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value ?? "");
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
}

/** A janela já venceu? */
export function janelaVencida(enviarApos: string, agora: Date): boolean {
  const p = (n: number) => String(n).padStart(2, "0");
  const agoraISO = `${agora.getFullYear()}-${p(agora.getMonth() + 1)}-${p(agora.getDate())}T${p(agora.getHours())}:${p(agora.getMinutes())}`;
  return enviarApos <= agoraISO;
}

export interface AtendimentoFila {
  id: number;
  identifier: string;
  paciente_id: number;
  paciente_name: string;
  paciente_phone: string;
  profissional_name: string;
  tipo_name: string;
  scheduled_date: string;
  start_time: string;
  status: string;
  nao_receber_whatsapp: number;
}

export async function carregarAtendimentoFila(
  tenant: string, atendimentoId: number,
): Promise<AtendimentoFila | null> {
  const row = await get<Record<string, unknown>>(
    `SELECT a.id, a.identifier, a.paciente_id, p.name as paciente_name, p.phone as paciente_phone,
            COALESCE(pr.name, '') as profissional_name, a.scheduled_date, a.start_time, a.status,
            COALESCE(p.nao_receber_whatsapp, 0) as nao_receber_whatsapp,
            COALESCE(t.name, '') as tipo_name
     FROM atendimentos a
     LEFT JOIN pacientes p ON p.id = a.paciente_id AND p.tenant_id = a.tenant_id
     LEFT JOIN profissionais pr ON pr.id = a.profissional_id AND pr.tenant_id = a.tenant_id
     LEFT JOIN tipos_atendimento t ON t.id = a.tipo_id AND t.tenant_id = a.tenant_id
     WHERE a.id = ? AND a.tenant_id = ?`,
    [atendimentoId, tenant],
  );
  if (!row) return null;
  return {
    id: row.id as number,
    identifier: row.identifier as string,
    paciente_id: row.paciente_id as number,
    paciente_name: row.paciente_name as string,
    paciente_phone: row.paciente_phone as string,
    profissional_name: row.profissional_name as string,
    tipo_name: row.tipo_name as string,
    scheduled_date: row.scheduled_date as string,
    start_time: row.start_time as string,
    status: row.status as string,
    nao_receber_whatsapp: row.nao_receber_whatsapp as number,
  };
}

export async function gerarFilaParaAtendimento(
  tenant: string,
  shopName: string,
  apt: AtendimentoFila,
  janelas: number[],
): Promise<void> {
  if (apt.nao_receber_whatsapp) return;
  if (["cancelado", "concluido", "faltou"].includes(apt.status)) return;

  const confMsg = confirmacaoDonoMessage({
    shopName,
    clientName: apt.paciente_name,
    tipoName: apt.tipo_name,
    profissionalName: apt.profissional_name,
    date: apt.scheduled_date,
    startTime: apt.start_time,
  });
  await run(
    `INSERT OR IGNORE INTO lembretes_fila
       (tenant_id, atendimento_id, tipo, janela_min, mensagem, enviar_apos, status)
     VALUES (?, ?, 'confirmacao', NULL, ?, datetime('now'), 'pendente')`,
    [tenant, apt.id, confMsg],
  );

  for (const janela of janelas) {
    const msg = reminderMessage({
      shopName,
      clientName: apt.paciente_name,
      tipoName: apt.tipo_name,
      profissionalName: apt.profissional_name,
      date: apt.scheduled_date,
      startTime: apt.start_time,
    });
    const enviarApos = dueISO(apt.scheduled_date, apt.start_time, janela);
    await run(
      `INSERT OR IGNORE INTO lembretes_fila
         (tenant_id, atendimento_id, tipo, janela_min, mensagem, enviar_apos, status)
       VALUES (?, ?, 'lembrete', ?, ?, ?, 'pendente')`,
      [tenant, apt.id, janela, msg, enviarApos],
    );
  }
}

export async function cancelarFilaPendente(tenant: string, atendimentoId: number): Promise<void> {
  await run(
    `UPDATE lembretes_fila SET status = 'cancelado'
     WHERE tenant_id = ? AND atendimento_id = ? AND status = 'pendente'`,
    [tenant, atendimentoId],
  );
}

export async function limparFilaPendente(tenant: string, atendimentoId: number): Promise<void> {
  await run(
    `DELETE FROM lembretes_fila WHERE tenant_id = ? AND atendimento_id = ? AND status = 'pendente'`,
    [tenant, atendimentoId],
  );
}

export async function listarFila(tenant: string, agora: Date = new Date()): Promise<FilaItem[]> {
  const rows = await query<Record<string, unknown>>(
    `SELECT lf.*, a.identifier, a.scheduled_date, a.start_time,
            p.id as paciente_id, p.name as paciente_name, p.phone as paciente_phone
     FROM lembretes_fila lf
     JOIN atendimentos a ON a.id = lf.atendimento_id AND a.tenant_id = lf.tenant_id
     JOIN pacientes p ON p.id = a.paciente_id AND p.tenant_id = a.tenant_id
     WHERE lf.tenant_id = ? AND lf.status = 'pendente'
       AND COALESCE(p.nao_receber_whatsapp, 0) = 0
       AND a.status NOT IN ('cancelado', 'concluido', 'faltou')
     ORDER BY lf.enviar_apos ASC, lf.id ASC`,
    [tenant],
  );
  const out: FilaItem[] = [];
  for (const row of rows) {
    const tipo = row.tipo as TipoFila;
    if (tipo === "lembrete" && !janelaVencida(String(row.enviar_apos), agora)) continue;
    const mensagem = String(row.mensagem ?? "");
    const phone = String(row.paciente_phone ?? "");
    out.push({
      id: row.id as number,
      atendimento_id: row.atendimento_id as number,
      identifier: String(row.identifier),
      paciente_id: row.paciente_id as number,
      paciente_name: String(row.paciente_name),
      paciente_phone: phone,
      tipo,
      janela_min: row.janela_min as number | null,
      mensagem,
      enviar_apos: String(row.enviar_apos),
      status: String(row.status),
      whatsapp_link: waMeLink(phone, mensagem),
      scheduled_date: String(row.scheduled_date),
      start_time: String(row.start_time),
    });
  }
  return out;
}

export async function marcarEnviado(
  tenant: string, filaId: number,
): Promise<{ ok: boolean; atendimento_id?: number; tipo?: string }> {
  const row = await get<{ id: number; atendimento_id: number; tipo: string; status: string }>(
    "SELECT id, atendimento_id, tipo, status FROM lembretes_fila WHERE id = ? AND tenant_id = ?",
    [filaId, tenant],
  );
  if (!row || row.status !== "pendente") return { ok: false };
  await run(
    `UPDATE lembretes_fila SET status = 'enviado', enviado_em = datetime('now')
     WHERE id = ? AND tenant_id = ?`,
    [filaId, tenant],
  );
  if (row.tipo === "confirmacao") {
    await run(
      `UPDATE atendimentos SET status = CASE WHEN status = 'agendado' THEN 'agendado' ELSE status END,
         updated_at = datetime('now')
       WHERE id = ? AND tenant_id = ?`,
      [row.atendimento_id, tenant],
    );
  }
  return { ok: true, atendimento_id: row.atendimento_id, tipo: row.tipo };
}
